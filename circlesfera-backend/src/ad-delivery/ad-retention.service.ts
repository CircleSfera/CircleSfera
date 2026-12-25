import {
  AD_RETENTION_FLAG,
  AD_RETENTION_FROM_DAY,
  AD_RETENTION_TO_DAY,
  type AdRetention,
  type AdRetentionGroup,
} from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Prisma } from '@prisma/client';
import { utcDay } from '../common/promotions/promotion-pacing.js';
import { ExperimentsService } from '../experiments/experiments.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const DAY_MS = 86_400_000;
// The person is known this long, as with the rest of what they do. The test
// takes nobody new after as long, or whoever is forgotten would come in again
// and count twice.
const KNOWN_DAYS = 90;
// The results of a test stay this long after it ends, of nobody.
const KEPT_DAYS = 365;
// Under so many people counted in a group, a difference says nothing.
const LEAST_COUNTED = 100;
// How sure the ends of the difference are: 95 of every 100 times.
const SURE = 1.96;

const daysAgo = (days: number) =>
  new Date((Math.floor(Date.now() / DAY_MS) - days) * DAY_MS);

// Whether ads make people leave. While its switch is on, some people are shown
// nothing that is paid for; of them and of the rest it is kept when they first
// would have seen something, and whether they came back a month later.
@Injectable()
export class AdRetentionService {
  private readonly logger = new Logger(AdRetentionService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ExperimentsService)
    private readonly experiments: ExperimentsService,
  ) {}

  // Whether this person is shown nothing that is paid for. Asked only when
  // there is something to show them: both groups are people who would have
  // seen it, and each stays in its own while they are known.
  async withholdsFrom(userId: string, day: string): Promise<boolean> {
    const flag = await this.experiments.flag(AD_RETENTION_FLAG);
    if (!flag.isEnabled) return false;
    const kept = await this.prisma.adRetention.findUnique({
      where: { userId },
      select: { withheld: true },
    });
    if (kept) return kept.withheld;
    const { percentage } = flag;
    if (percentage === 0) return false;
    const startedOn = new Date(`${day}T00:00:00.000Z`);
    const takesNobody = await this.prisma.adRetention.findFirst({
      where: {
        endedOn: null,
        percentage,
        startedOn: { lt: new Date(startedOn.getTime() - KNOWN_DAYS * DAY_MS) },
      },
      select: { id: true },
    });
    if (takesNobody) return false;
    const withheld = await this.experiments.isFeatureEnabled(
      AD_RETENTION_FLAG,
      userId,
    );
    await this.prisma.adRetention.createMany({
      data: [{ userId, withheld, percentage, startedOn }],
      skipDuplicates: true,
    });
    // Asked twice at the same moment, the first to be kept is their group.
    const first = await this.prisma.adRetention.findUnique({
      where: { userId },
      select: { withheld: true },
    });
    return first?.withheld ?? withheld;
  }

  // Every day: who came back is counted, a test that is over is ended, and
  // nothing is kept longer than it should.
  @Cron(CronExpression.EVERY_DAY_AT_5AM)
  async countDue(): Promise<void> {
    try {
      await this.endOthersThan(await this.experiments.flag(AD_RETENTION_FLAG));
      await this.prisma.adRetention.updateMany({
        where: {
          userId: { not: null },
          startedOn: { lt: daysAgo(KNOWN_DAYS) },
        },
        data: { userId: null },
      });
      // Of whoever is not known any more only the total of their group stays,
      // from the first day of any of them.
      await this.alone(
        (tx) => tx.$executeRaw`
        WITH gone AS (
          DELETE FROM "ad_retention"
          WHERE "userId" IS NULL AND "cameBack" IS NOT NULL
          RETURNING *
        )
        INSERT INTO "ad_retention"
          ("id", "withheld", "percentage", "startedOn", "cameBack", "endedOn", "people")
        SELECT gen_random_uuid()::text, "withheld", "percentage",
          min("startedOn"), "cameBack", "endedOn", sum("people")::int
        FROM gone
        GROUP BY "withheld", "percentage", "cameBack", "endedOn"
      `,
      );
      await this.prisma.adRetention.deleteMany({
        where: { endedOn: { lt: daysAgo(KEPT_DAYS) } },
      });
    } catch (error) {
      this.logger.error('Who came back was not counted', error);
    }
  }

  // One test ends when it is turned off or its percentage changes, as soon as
  // staff do it: put back as it was, it is another. Whoever has had the time to
  // come back is counted first, or they would be lost with the rest. At nought
  // it takes nobody and goes on counting.
  async endOthersThan({
    isEnabled,
    percentage,
  }: {
    isEnabled: boolean;
    percentage: number;
  }): Promise<void> {
    await this.countWhoCameBack();
    if (isEnabled && percentage === 0) return;
    const ends = {
      endedOn: null,
      ...(isEnabled ? { percentage: { not: percentage } } : {}),
    };
    await this.alone(async (tx) => {
      // It says nothing of whoever had not had the time.
      await tx.adRetention.deleteMany({ where: { ...ends, cameBack: null } });
      await tx.adRetention.updateMany({
        where: ends,
        data: { endedOn: new Date(`${utcDay()}T00:00:00.000Z`), userId: null },
      });
    });
  }

  // Ending a test and making totals of its rows wait for each other: a total
  // written meanwhile would not be seen by the end, and would stay open.
  private alone(
    work: (tx: Prisma.TransactionClient) => Promise<unknown>,
  ): Promise<void> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ad_retention'))`;
        await work(tx);
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  }

  // Counts whoever has had the time to come back, the same way in both groups:
  // an account that was closed did not. Only when each person was last here is
  // kept, so it is asked once, on the day after the last one.
  private async countWhoCameBack(): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "ad_retention" r
      SET "cameBack" = EXISTS (
        SELECT 1 FROM "users" u
        WHERE u."id" = r."userId"
          AND u."isActive" = true
          AND u."lastSeenAt" >= r."startedOn" + ${AD_RETENTION_FROM_DAY}::int
      )
      WHERE r."cameBack" IS NULL
        AND r."startedOn" < ${utcDay(daysAgo(AD_RETENTION_TO_DAY))}::date
    `;
  }

  // Of the test that goes on, or of the last one: two together are made up of
  // people of other days, and that alone would look like a difference.
  async results(): Promise<AdRetention> {
    const last = await this.prisma.adRetention.findFirst({
      orderBy: [
        { endedOn: { sort: 'desc', nulls: 'first' } },
        { startedOn: 'desc' },
      ],
      select: { endedOn: true, percentage: true },
    });
    const rows = last
      ? await this.prisma.adRetention.groupBy({
          by: ['withheld', 'cameBack'],
          where: last,
          _sum: { people: true },
        })
      : [];
    const groupOf = (withheld: boolean): AdRetentionGroup => {
      const count = (which: (cameBack: boolean | null) => boolean) =>
        rows
          .filter((row) => row.withheld === withheld && which(row.cameBack))
          .reduce((sum, row) => sum + (row._sum.people ?? 0), 0);
      return {
        people: count(() => true),
        counted: count((cameBack) => cameBack !== null),
        cameBack: count((cameBack) => cameBack === true),
      };
    };
    const withAds = groupOf(false);
    const withoutAds = groupOf(true);
    return { withAds, withoutAds, difference: between(withAds, withoutAds) };
  }
}

// How many more of every hundred came back with ads than without, and between
// what it may really be (Newcombe's interval, which holds when nearly nobody
// or nearly everybody comes back); null while too few have been counted.
function between(
  withAds: AdRetentionGroup,
  withoutAds: AdRetentionGroup,
): AdRetention['difference'] {
  const groups = [withAds, withoutAds];
  if (groups.some(({ counted }) => counted < LEAST_COUNTED)) return null;
  const [one, other] = groups.map(shareOf);
  const points = one.share - other.share;
  const inPoints = (value: number) => Math.round(value * 1000) / 10;
  return {
    points: inPoints(points),
    low: inPoints(
      points - Math.hypot(one.share - one.low, other.high - other.share),
    ),
    high: inPoints(
      points + Math.hypot(one.high - one.share, other.share - other.low),
    ),
  };
}

// The share that came back, and between what it may really be (Wilson's).
function shareOf({ cameBack, counted }: AdRetentionGroup) {
  const share = cameBack / counted;
  const square = SURE ** 2;
  const middle = share + square / (2 * counted);
  const reach =
    SURE *
    Math.sqrt((share * (1 - share)) / counted + square / (4 * counted ** 2));
  const all = 1 + square / counted;
  return { share, low: (middle - reach) / all, high: (middle + reach) / all };
}
