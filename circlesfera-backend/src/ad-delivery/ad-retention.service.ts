import {
  AD_RETENTION_FLAG,
  AD_RETENTION_FROM_DAY,
  AD_RETENTION_TO_DAY,
  type AdRetention,
  type AdRetentionGroup,
} from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { utcDay } from '../common/promotions/promotion-pacing.js';
import { ExperimentsService } from '../experiments/experiments.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const DAY_MS = 86_400_000;
// The person is known this long, as with the rest of what they do. The test
// takes nobody new after as long, or whoever is forgotten would come in again
// and count twice.
const KNOWN_DAYS = 90;
// The results stay this long, of nobody.
const KEPT_DAYS = 365;
// Under so many people counted in a group, a difference says nothing.
const LEAST_COUNTED = 100;
// How sure the ends of the difference are: 95 of every 100 times.
const SURE = 1.96;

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
    const isOver = await this.prisma.adRetention.findFirst({
      where: {
        percentage,
        startedOn: { lt: new Date(startedOn.getTime() - KNOWN_DAYS * DAY_MS) },
      },
      select: { id: true },
    });
    if (isOver) return false;
    const withheld = await this.experiments.isFeatureEnabled(
      AD_RETENTION_FLAG,
      userId,
    );
    await this.prisma.adRetention.createMany({
      data: [{ userId, withheld, percentage, startedOn }],
      skipDuplicates: true,
    });
    return withheld;
  }

  // Counts whoever has had the time to come back, the same way in both groups:
  // an account that was closed did not.
  @Cron(CronExpression.EVERY_DAY_AT_5AM)
  async countDue(): Promise<void> {
    const today = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    const before = (days: number) => new Date(today - days * DAY_MS);
    try {
      const isOn = (await this.experiments.flag(AD_RETENTION_FLAG)).isEnabled;
      if (isOn) {
        await this.prisma.$executeRaw`
          UPDATE "ad_retention" r
          SET "cameBack" = EXISTS (
            SELECT 1 FROM "users" u
            WHERE u."id" = r."userId"
              AND u."isActive" = true
              AND u."lastSeenAt" >= r."startedOn" + ${AD_RETENTION_FROM_DAY}::int
          )
          WHERE r."cameBack" IS NULL
            AND r."startedOn" < ${utcDay(before(AD_RETENTION_TO_DAY))}::date
        `;
      } else {
        // Over: it says nothing of whoever had not had the time.
        await this.prisma.adRetention.deleteMany({ where: { cameBack: null } });
      }
      await this.prisma.adRetention.updateMany({
        where: {
          userId: { not: null },
          ...(isOn ? { startedOn: { lt: before(KNOWN_DAYS) } } : {}),
        },
        data: { userId: null },
      });
      await this.prisma.adRetention.deleteMany({
        where: { startedOn: { lt: before(KEPT_DAYS) } },
      });
    } catch (error) {
      this.logger.error('Who came back was not counted', error);
    }
  }

  // Of the percentage there is now: at another one the two groups were made
  // up of people of other days, and that alone would look like a difference.
  async results(): Promise<AdRetention> {
    const { percentage } = await this.experiments.flag(AD_RETENTION_FLAG);
    const rows = await this.prisma.adRetention.groupBy({
      by: ['withheld', 'cameBack'],
      where: { percentage },
      _count: { _all: true },
    });
    const groupOf = (withheld: boolean): AdRetentionGroup => {
      const count = (which: (cameBack: boolean | null) => boolean) =>
        rows
          .filter((row) => row.withheld === withheld && which(row.cameBack))
          .reduce((sum, row) => sum + row._count._all, 0);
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
