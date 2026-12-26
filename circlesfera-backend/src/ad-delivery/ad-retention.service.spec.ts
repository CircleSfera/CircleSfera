import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExperimentsService } from '../experiments/experiments.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { AdRetentionService } from './ad-retention.service.js';

describe('whether ads make people leave', () => {
  const table = {
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    createMany: vi.fn(),
    deleteMany: vi.fn(),
    updateMany: vi.fn(),
    groupBy: vi.fn(),
  };
  const executeRaw = vi.fn();
  const experiments = { flag: vi.fn(), isFeatureEnabled: vi.fn() };
  const client = { adRetention: table, $executeRaw: executeRaw };
  const service = new AdRetentionService(
    {
      ...client,
      $transaction: (work: (tx: unknown) => unknown) => work(client),
    } as unknown as PrismaService,
    experiments as unknown as ExperimentsService,
  );
  // The statements run, by the word they begin with.
  const statements = () =>
    executeRaw.mock.calls.map(([text]) => text.join('?').trim().split(' ')[0]);
  const turn = (isEnabled: boolean, percentage = 10) =>
    experiments.flag.mockResolvedValue({ isEnabled, percentage });
  const rows = (...all: [boolean, boolean | null, number][]) =>
    table.groupBy.mockResolvedValue(
      all.map(([withheld, cameBack, count]) => ({
        withheld,
        cameBack,
        _sum: { people: count },
      })),
    );

  beforeEach(() => {
    vi.resetAllMocks();
    turn(true);
    table.findUnique.mockResolvedValue(null);
    table.findFirst.mockResolvedValue(null);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('who is shown nothing that is paid for', () => {
    it.each([
      ['off', false, 10],
      ['on for nobody', true, 0],
    ])(
      'nobody new while its switch is %s, and nothing is kept',
      async (_, isOn, percentage) => {
        turn(isOn, percentage);
        experiments.isFeatureEnabled.mockResolvedValue(true);
        expect(await service.withholdsFrom('eva', '2026-05-02')).toBe(false);
        expect(table.createMany).not.toHaveBeenCalled();
      },
    );

    it('nobody at all once it is off, not even who was', async () => {
      turn(false);
      table.findUnique.mockResolvedValue({ withheld: true });
      expect(await service.withholdsFrom('eva', '2026-05-02')).toBe(false);
    });

    it.each([true, false])(
      'keeps the group of each person from the first day: %s',
      async (withheld) => {
        experiments.isFeatureEnabled.mockResolvedValue(withheld);
        expect(await service.withholdsFrom('eva', '2026-05-02')).toBe(withheld);
        expect(experiments.isFeatureEnabled).toHaveBeenCalledWith(
          'ads_withheld',
          'eva',
        );
        expect(table.createMany).toHaveBeenCalledWith({
          data: [
            {
              userId: 'eva',
              withheld,
              percentage: 10,
              startedOn: new Date('2026-05-02T00:00:00Z'),
            },
          ],
          skipDuplicates: true,
        });
      },
    );

    it('tells the group that was kept when they were asked about twice at once', async () => {
      experiments.isFeatureEnabled.mockResolvedValue(false);
      table.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ withheld: true });
      expect(await service.withholdsFrom('eva', '2026-05-02')).toBe(true);
    });

    it('takes nobody new 90 days after the first one, or they would count twice', async () => {
      table.findFirst.mockResolvedValue({ id: 'first' });
      experiments.isFeatureEnabled.mockResolvedValue(true);
      expect(await service.withholdsFrom('eva', '2026-06-10')).toBe(false);
      expect(table.findFirst.mock.calls[0][0].where).toEqual({
        endedOn: null,
        percentage: 10,
        startedOn: { lt: new Date('2026-03-12T00:00:00Z') },
      });
      expect(table.createMany).not.toHaveBeenCalled();
    });

    it('does not move anybody to the other group when the percentage changes', async () => {
      table.findUnique.mockResolvedValue({ withheld: false });
      experiments.isFeatureEnabled.mockResolvedValue(true);
      expect(await service.withholdsFrom('eva', '2026-05-02')).toBe(false);
      expect(table.createMany).not.toHaveBeenCalled();
    });
  });

  describe('each night', () => {
    beforeEach(() => {
      vi.useFakeTimers({
        toFake: ['Date'],
        now: new Date('2026-06-10T05:00Z'),
      });
    });

    const today = new Date('2026-06-10T00:00:00Z');

    it('counts who has had the time to come back, and forgets what ended a year ago', async () => {
      await service.countDue();
      const [, from, before] = executeRaw.mock.calls[0];
      expect(from).toBe(30);
      expect(before).toBe('2026-05-05');
      // The person is let go 90 days after they came in.
      expect(table.updateMany).toHaveBeenCalledWith({
        where: {
          userId: { not: null },
          startedOn: { lt: new Date('2026-03-12T00:00:00Z') },
        },
        data: { userId: null },
      });
      expect(table.deleteMany).toHaveBeenCalledWith({
        where: { endedOn: { lt: new Date('2025-06-10T00:00:00Z') } },
      });
    });

    it('ends the test of another percentage, not the one there is now', async () => {
      await service.countDue();
      const ends = { endedOn: null, percentage: { not: 10 } };
      expect(table.deleteMany).toHaveBeenCalledWith({
        where: { ...ends, cameBack: null },
      });
      expect(table.updateMany).toHaveBeenCalledWith({
        where: ends,
        data: { endedOn: today, userId: null },
      });
    });

    it.each([
      [{ isEnabled: false, percentage: 10 }, { endedOn: null }],
      [
        { isEnabled: true, percentage: 20 },
        { endedOn: null, percentage: { not: 20 } },
      ],
    ])('ends as soon as staff change its switch: %j', async (flag, others) => {
      await service.endOthersThan(flag);
      expect(table.deleteMany).toHaveBeenCalledWith({
        where: { ...others, cameBack: null },
      });
      expect(table.updateMany).toHaveBeenCalledWith({
        where: others,
        data: { endedOn: expect.any(Date), userId: null },
      });
      // Whoever had had the time was counted first.
      expect(executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
        table.deleteMany.mock.invocationCallOrder[0],
      );
    });

    it('takes nobody out before the count is done', async () => {
      let counted: () => void = () => undefined;
      executeRaw.mockReturnValue(
        new Promise<void>((done) => {
          counted = done;
        }),
      );
      const ended = service.endOthersThan({ isEnabled: false, percentage: 10 });
      await new Promise(setImmediate);
      expect(executeRaw).toHaveBeenCalledTimes(1);
      expect(table.deleteMany).not.toHaveBeenCalled();
      counted();
      await ended;
      expect(table.deleteMany).toHaveBeenCalledTimes(1);
    });

    it('goes on counting while it is on for nobody new', async () => {
      turn(true, 0);
      await service.countDue();
      expect(statements()).toEqual(['UPDATE', 'SELECT', 'WITH']);
      expect(table.deleteMany).toHaveBeenCalledTimes(1);
      expect(table.updateMany).toHaveBeenCalledTimes(1);
    });

    it('once it is off, keeps the totals and nobody’s name', async () => {
      turn(false);
      await service.countDue();
      // The end and the totals each wait for their turn.
      expect(statements()).toEqual(['UPDATE', 'SELECT', 'SELECT', 'WITH']);
      expect(table.deleteMany).toHaveBeenCalledWith({
        where: { endedOn: null, cameBack: null },
      });
      expect(table.updateMany).toHaveBeenCalledWith({
        where: { endedOn: null },
        data: { endedOn: today, userId: null },
      });
    });

    it('the server goes on when it cannot be counted', async () => {
      const said = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      executeRaw.mockRejectedValue(new Error('down'));
      await expect(service.countDue()).resolves.toBeUndefined();
      expect(said).toHaveBeenCalledTimes(1);
    });
  });

  describe('its results', () => {
    const last = { endedOn: null, percentage: 10 };
    beforeEach(() => table.findFirst.mockResolvedValue(last));

    it('are the people of each group, and the difference with its margin', async () => {
      rows(
        [false, true, 600],
        [false, false, 900],
        [false, null, 300],
        [true, true, 80],
        [true, false, 80],
        [true, null, 40],
      );
      expect(await service.results()).toEqual({
        withAds: { people: 1800, counted: 1500, cameBack: 600 },
        withoutAds: { people: 200, counted: 160, cameBack: 80 },
        difference: { points: -10, low: -18, high: -1.9 },
      });
      // Of one test, never of two together.
      expect(table.groupBy.mock.calls[0][0].where).toEqual(last);
    });

    it('are not sure of a difference when nearly nobody comes back', async () => {
      rows([false, true, 30], [false, false, 1470], [true, false, 100]);
      const { difference } = await service.results();
      expect(difference?.points).toBe(2);
      expect(difference?.low).toBeLessThan(0);
    });

    it('give no difference until a hundred people of each group are counted', async () => {
      rows([false, true, 500], [true, true, 99], [true, null, 50]);
      expect((await service.results()).difference).toBeNull();
      rows([false, true, 500], [true, true, 100]);
      expect((await service.results()).difference).toMatchObject({ points: 0 });
    });

    it('are empty before anybody is in it', async () => {
      table.findFirst.mockResolvedValue(null);
      const nobody = { people: 0, counted: 0, cameBack: 0 };
      expect(await service.results()).toEqual({
        withAds: nobody,
        withoutAds: nobody,
        difference: null,
      });
    });
  });
});
