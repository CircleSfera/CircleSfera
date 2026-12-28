import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service.js';

const DAY_MS = 86_400_000;
const WEEKS_SHOWN = 13;
// Fewer people than these are told apart too easily: they are not shown.
export const SMALLEST_GROUP = 10;

// How many days after joining it is looked at, and where it is kept.
const LOOKS = [
  { days: 1, kept: 'after1' },
  { days: 7, kept: 'after7' },
  { days: 30, kept: 'after30' },
] as const;
type Kept = (typeof LOOKS)[number]['kept'];

export interface StayedShare {
  /** Of those who joined, the ones whose day to be looked at has come. */
  counted: number;
  active: number;
}

type Stayed = Record<Kept, StayedShare | null>;

export interface WhoStays {
  smallest: number;
  weeks: Array<
    Stayed & {
      /** The Monday of the week, in UTC. */
      week: string;
      /** Null when too few joined to say anything of them. */
      people: number | null;
      /** How many of them have a plan now. */
      subscribed: number | null;
    }
  >;
  /** All the weeks shown together, and nobody of those that are not. */
  all: Stayed;
}

const today = () => Math.floor(Date.now() / DAY_MS) * DAY_MS;

const mondayOf = (day: Date) =>
  new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * DAY_MS)
    .toISOString()
    .slice(0, 10);

/**
 * How many of those who joined are still active a day, a week and a month
 * later. Only when each person was last here is known, so it is looked at
 * once, when that day is over, and kept as a total of nobody in particular.
 */
@Injectable()
export class WhoStaysService {
  private readonly logger = new Logger(WhoStaysService.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  // Every hour, so that a server that was down at midnight does not lose the
  // day; what is already counted stays as it is. A day nobody looked at while
  // it lasted is left out, for later it would count who came back afterwards.
  @Cron('10 * * * *', { timeZone: 'UTC' })
  async countDue(): Promise<void> {
    try {
      const yesterday = new Date(today() - DAY_MS);
      const people = await this.prisma.user.count({
        where: this.joinedOn(yesterday),
      });
      if (people > 0) {
        await this.prisma.joinedDay.createMany({
          data: [{ day: yesterday, people }],
          skipDuplicates: true,
        });
      }
      for (const { days, kept } of LOOKS) {
        await this.countActive(days, kept);
      }
    } catch (error) {
      this.logger.error('Who stays was not counted', error);
    }
  }

  async results(): Promise<WhoStays> {
    const thisWeek = new Date(`${mondayOf(new Date(today()))}T00:00:00.000Z`);
    const since = new Date(thisWeek.getTime() - (WEEKS_SHOWN - 1) * 7 * DAY_MS);
    const [days, payers] = await Promise.all([
      this.prisma.joinedDay.findMany({
        where: { day: { gte: since } },
        orderBy: { day: 'desc' },
      }),
      this.prisma.user.findMany({
        where: {
          createdAt: { gte: since },
          isTestAccount: false,
          platformSubscriptions: { some: { status: 'ACTIVE' } },
        },
        select: { createdAt: true },
      }),
    ]);

    const byWeek = new Map<string, typeof days>();
    for (const day of days) {
      const week = mondayOf(day.day);
      byWeek.set(week, [...(byWeek.get(week) ?? []), day]);
    }
    const shown: typeof days = [];
    const weeks = [...byWeek].map(([week, ofWeek]) => {
      const people = ofWeek.reduce((sum, day) => sum + day.people, 0);
      if (people < SMALLEST_GROUP) {
        return {
          week,
          people: null,
          after1: null,
          after7: null,
          after30: null,
          subscribed: null,
        };
      }
      shown.push(...ofWeek);
      return {
        week,
        people,
        ...stayed(ofWeek),
        subscribed: payers.filter(
          ({ createdAt }) =>
            mondayOf(
              new Date(Math.floor(createdAt.getTime() / DAY_MS) * DAY_MS),
            ) === week,
        ).length,
      };
    });
    return { smallest: SMALLEST_GROUP, weeks, all: stayed(shown) };
  }

  private async countActive(days: number, kept: Kept): Promise<void> {
    const day = new Date(today() - (days + 1) * DAY_MS);
    const due = await this.prisma.joinedDay.findFirst({
      where: { day, [kept]: null },
      select: { day: true },
    });
    if (!due) return;
    const active = await this.prisma.user.count({
      where: {
        ...this.joinedOn(day),
        isActive: true,
        lastSeenAt: { gte: new Date(day.getTime() + days * DAY_MS) },
      },
    });
    await this.prisma.joinedDay.updateMany({
      where: { day, [kept]: null },
      data: { [kept]: active },
    });
  }

  private joinedOn(day: Date) {
    return {
      isTestAccount: false,
      createdAt: { gte: day, lt: new Date(day.getTime() + DAY_MS) },
    };
  }
}

// How many stayed of those already looked at; null while they are too few.
function stayed(days: Array<{ people: number } & Record<Kept, number | null>>) {
  const share = (kept: Kept): StayedShare | null => {
    const looked = days.filter((day) => day[kept] !== null);
    const counted = looked.reduce((sum, day) => sum + day.people, 0);
    if (counted < SMALLEST_GROUP) return null;
    const active = looked.reduce((sum, day) => sum + (day[kept] ?? 0), 0);
    return { counted, active };
  };
  return {
    after1: share('after1'),
    after7: share('after7'),
    after30: share('after30'),
  };
}
