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
// The results stay this long, without the person once the test is over.
const KEPT_DAYS = 365;
// Under so many people counted in a group, a difference says nothing.
const LEAST_COUNTED = 100;
// How sure the margin of the difference is: 95 of every 100 times.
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
  // seen it, and each stays in its own until the test ends.
  async withholdsFrom(userId: string, day: string): Promise<boolean> {
    if (!(await this.isOn())) return false;
    const kept = await this.prisma.adRetention.findUnique({
      where: { userId },
      select: { withheld: true },
    });
    if (kept) return kept.withheld;
    const withheld = await this.experiments.isFeatureEnabled(
      AD_RETENTION_FLAG,
      userId,
    );
    await this.prisma.adRetention.createMany({
      data: [{ userId, withheld, startedOn: new Date(`${day}T00:00:00.000Z`) }],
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
      if (await this.isOn()) {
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
        // Over: it says nothing of whoever had not had the time, and it is
        // nobody's any more.
        await this.prisma.adRetention.deleteMany({ where: { cameBack: null } });
        await this.prisma.adRetention.updateMany({
          where: { userId: { not: null } },
          data: { userId: null },
        });
      }
      await this.prisma.adRetention.deleteMany({
        where: { startedOn: { lt: before(KEPT_DAYS) } },
      });
    } catch (error) {
      this.logger.error('Who came back was not counted', error);
    }
  }

  async results(): Promise<AdRetention> {
    const rows = await this.prisma.adRetention.groupBy({
      by: ['withheld', 'cameBack'],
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

  private async isOn(): Promise<boolean> {
    const flag = await this.experiments.flag(AD_RETENTION_FLAG);
    return flag.isEnabled && flag.percentage > 0;
  }
}

// How many more of every hundred came back with ads than without, and how far
// from that it may really be; null while too few have been counted.
function between(
  withAds: AdRetentionGroup,
  withoutAds: AdRetentionGroup,
): AdRetention['difference'] {
  const groups = [withAds, withoutAds];
  if (groups.some(({ counted }) => counted < LEAST_COUNTED)) return null;
  const [one, other] = groups.map(({ cameBack, counted }) => {
    const share = cameBack / counted;
    return { share, spread: (share * (1 - share)) / counted };
  });
  const inPoints = (value: number) => Math.round(value * 1000) / 10;
  return {
    points: inPoints(one.share - other.share),
    margin: inPoints(SURE * Math.sqrt(one.spread + other.spread)),
  };
}
