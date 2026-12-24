import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExperimentsService } from '../experiments/experiments.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { AdRetentionService } from './ad-retention.service.js';

describe('whether ads make people leave', () => {
  const table = {
    findUnique: vi.fn(),
    createMany: vi.fn(),
    deleteMany: vi.fn(),
    updateMany: vi.fn(),
    groupBy: vi.fn(),
  };
  const executeRaw = vi.fn();
  const experiments = { flag: vi.fn(), isFeatureEnabled: vi.fn() };
  const service = new AdRetentionService(
    { adRetention: table, $executeRaw: executeRaw } as unknown as PrismaService,
    experiments as unknown as ExperimentsService,
  );
  const turn = (isEnabled: boolean, percentage = 10) =>
    experiments.flag.mockResolvedValue({ isEnabled, percentage });
  const rows = (...all: [boolean, boolean | null, number][]) =>
    table.groupBy.mockResolvedValue(
      all.map(([withheld, cameBack, count]) => ({
        withheld,
        cameBack,
        _count: { _all: count },
      })),
    );

  beforeEach(() => {
    vi.resetAllMocks();
    turn(true);
    table.findUnique.mockResolvedValue(null);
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
      'nobody while its switch is %s, and nothing is kept',
      async (_, isOn, percentage) => {
        turn(isOn, percentage);
        experiments.isFeatureEnabled.mockResolvedValue(true);
        expect(await service.withholdsFrom('eva', '2026-05-02')).toBe(false);
        expect(table.findUnique).not.toHaveBeenCalled();
        expect(table.createMany).not.toHaveBeenCalled();
      },
    );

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
              startedOn: new Date('2026-05-02T00:00:00Z'),
            },
          ],
          skipDuplicates: true,
        });
      },
    );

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

    it('counts who has had the time to come back, and forgets what is a year old', async () => {
      await service.countDue();
      const [, from, before] = executeRaw.mock.calls[0];
      expect(from).toBe(30);
      expect(before).toBe('2026-05-05');
      expect(table.updateMany).not.toHaveBeenCalled();
      expect(table.deleteMany.mock.calls).toEqual([
        [{ where: { startedOn: { lt: new Date('2025-06-10T00:00:00Z') } } }],
      ]);
    });

    it('once it is off, keeps the totals and nobody’s name', async () => {
      turn(false);
      await service.countDue();
      expect(executeRaw).not.toHaveBeenCalled();
      expect(table.deleteMany).toHaveBeenCalledWith({
        where: { cameBack: null },
      });
      expect(table.updateMany).toHaveBeenCalledWith({
        where: { userId: { not: null } },
        data: { userId: null },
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
        difference: { points: -10, margin: 8.1 },
      });
    });

    it('give no difference until a hundred people of each group are counted', async () => {
      rows([false, true, 500], [true, true, 99], [true, null, 50]);
      expect((await service.results()).difference).toBeNull();
      rows([false, true, 500], [true, true, 100]);
      expect((await service.results()).difference).toEqual({
        points: 0,
        margin: 0,
      });
    });

    it('are empty before anybody is in it', async () => {
      rows();
      const nobody = { people: 0, counted: 0, cameBack: 0 };
      expect(await service.results()).toEqual({
        withAds: nobody,
        withoutAds: nobody,
        difference: null,
      });
    });
  });
});
