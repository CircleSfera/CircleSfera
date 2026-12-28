import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhoStaysService } from './who-stays.service.js';

const day = (date: string) => new Date(`${date}T00:00:00.000Z`);

describe('WhoStaysService', () => {
  const prisma = {
    user: { count: vi.fn(), findMany: vi.fn() },
    joinedDay: {
      createMany: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
  };
  const service = new WhoStaysService(prisma as never);

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    // A Wednesday.
    vi.setSystemTime(new Date('2026-03-11T00:10:00Z'));
    prisma.user.count.mockResolvedValue(0);
    prisma.user.findMany.mockResolvedValue([]);
    prisma.joinedDay.findFirst.mockResolvedValue(null);
  });
  afterEach(() => vi.useRealTimers());

  describe('counting', () => {
    it('keeps how many joined yesterday, once, test accounts apart', async () => {
      prisma.user.count.mockResolvedValue(12);
      await service.countDue();

      expect(prisma.user.count).toHaveBeenCalledExactlyOnceWith({
        where: {
          isTestAccount: false,
          createdAt: { gte: day('2026-03-10'), lt: day('2026-03-11') },
        },
      });
      expect(prisma.joinedDay.createMany).toHaveBeenCalledWith({
        data: [{ day: day('2026-03-10'), people: 12 }],
        skipDuplicates: true,
      });
    });

    it('keeps nothing of a day nobody joined', async () => {
      await service.countDue();
      expect(prisma.joinedDay.createMany).not.toHaveBeenCalled();
    });

    it.each([
      [1, 'after1', '2026-03-09', '2026-03-10', '2026-03-10'],
      [7, 'after7', '2026-03-03', '2026-03-04', '2026-03-10'],
      [30, 'after30', '2026-02-08', '2026-02-09', '2026-03-10'],
    ])(
      'counts who was here %i days after joining, once that day is over',
      async (_days, kept, joined, next, from) => {
        prisma.joinedDay.findFirst.mockImplementation(async ({ where }) =>
          kept in where ? { day: where.day } : null,
        );
        prisma.user.count.mockResolvedValueOnce(0).mockResolvedValueOnce(4);
        await service.countDue();

        expect(prisma.user.count).toHaveBeenLastCalledWith({
          where: {
            isTestAccount: false,
            createdAt: { gte: day(joined), lt: day(next) },
            isActive: true,
            lastSeenAt: { gte: day(from) },
          },
        });
        // What is already counted stays as it is.
        expect(prisma.joinedDay.updateMany).toHaveBeenCalledExactlyOnceWith({
          where: { day: day(joined), [kept]: null },
          data: { [kept]: 4 },
        });
      },
    );

    it('looks at who was here only in the first hours of the next day', async () => {
      vi.setSystemTime(new Date('2026-03-11T06:10:00Z'));
      prisma.user.count.mockResolvedValue(12);
      prisma.joinedDay.findFirst.mockResolvedValue({ day: day('2026-03-09') });
      await service.countDue();
      expect(prisma.joinedDay.createMany).toHaveBeenCalledTimes(1);
      expect(prisma.joinedDay.updateMany).not.toHaveBeenCalled();
    });

    it('logs what fails, with no error of its own', async () => {
      const logged = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      prisma.user.count.mockRejectedValue(new Error('down'));
      await expect(service.countDue()).resolves.toBeUndefined();
      expect(logged).toHaveBeenCalledTimes(1);
    });
  });

  describe('results', () => {
    const joined = (
      date: string,
      people: number,
      after: [number | null, number | null, number | null],
    ) => ({
      day: day(date),
      people,
      after1: after[0],
      after7: after[1],
      after30: after[2],
    });

    it('adds up the days of each week, of those already looked at', async () => {
      prisma.joinedDay.findMany.mockResolvedValue([
        joined('2026-03-10', 20, [null, null, null]),
        joined('2026-03-08', 10, [4, null, null]),
        joined('2026-03-02', 10, [6, 3, null]),
        joined('2026-02-02', 40, [20, 16, 9]),
      ]);
      prisma.user.findMany.mockResolvedValue([
        { createdAt: new Date('2026-03-08T23:59:59Z') },
        { createdAt: new Date('2026-02-02T00:00:00Z') },
        // Of a day not counted: not among the people of the week.
        { createdAt: new Date('2026-02-03T10:00:00Z') },
      ]);

      expect(await service.results()).toEqual({
        smallest: 10,
        weeks: [
          {
            week: '2026-03-09',
            people: 20,
            after1: null,
            after7: null,
            after30: null,
            subscribed: 0,
          },
          {
            // From Monday to Sunday.
            week: '2026-03-02',
            people: 20,
            after1: { counted: 20, active: 10 },
            after7: { counted: 10, active: 3 },
            after30: null,
            subscribed: 1,
          },
          {
            week: '2026-02-02',
            people: 40,
            after1: { counted: 40, active: 20 },
            after7: { counted: 40, active: 16 },
            after30: { counted: 40, active: 9 },
            subscribed: 1,
          },
        ],
        all: {
          after1: { counted: 60, active: 30 },
          after7: { counted: 50, active: 19 },
          after30: { counted: 40, active: 9 },
        },
      });
      // Thirteen weeks, this one included, and who has a plan now.
      expect(prisma.joinedDay.findMany.mock.calls[0][0].where).toEqual({
        day: { gte: day('2025-12-15') },
      });
      expect(prisma.user.findMany.mock.calls[0][0]).toEqual({
        where: {
          createdAt: { gte: day('2025-12-15') },
          isTestAccount: false,
          platformSubscriptions: {
            some: {
              status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] },
              addOn: false,
            },
          },
        },
        select: { createdAt: true },
      });
    });

    it('says nothing of a group too small, nor lets the total tell it', async () => {
      prisma.joinedDay.findMany.mockResolvedValue([
        joined('2026-03-02', 9, [9, 9, null]),
        joined('2026-02-23', 12, [6, 3, null]),
        joined('2026-02-16', 6, [1, 1, null]),
        joined('2026-02-17', 6, [null, 1, null]),
      ]);
      prisma.user.findMany.mockResolvedValue([
        { createdAt: new Date('2026-03-02T10:00:00Z') },
      ]);

      const { weeks, all } = await service.results();
      expect(weeks[0]).toEqual({
        week: '2026-03-02',
        people: null,
        after1: null,
        after7: null,
        after30: null,
        subscribed: null,
      });
      // Enough people, too few of them looked at.
      expect(weeks[2]).toMatchObject({
        people: 12,
        after1: null,
        after7: { counted: 12, active: 2 },
      });
      expect(all).toEqual({
        after1: { counted: 12, active: 6 },
        after7: { counted: 24, active: 5 },
        after30: null,
      });
    });

    it('has nothing to say before anyone is counted', async () => {
      prisma.joinedDay.findMany.mockResolvedValue([]);
      expect(await service.results()).toEqual({
        smallest: 10,
        weeks: [],
        all: { after1: null, after7: null, after30: null },
      });
    });
  });
});
