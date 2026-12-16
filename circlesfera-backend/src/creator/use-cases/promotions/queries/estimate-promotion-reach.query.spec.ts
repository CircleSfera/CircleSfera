import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bornBeforeAge } from '../../../../common/utils/ad-age.util.js';
import { EstimatePromotionReachQuery } from './estimate-promotion-reach.query.js';

describe('EstimatePromotionReachQuery', () => {
  const prisma = { $queryRaw: vi.fn() };
  const cache = { get: vi.fn(), set: vi.fn() };
  const query = new EstimatePromotionReachQuery(
    prisma as never,
    cache as never,
  );

  beforeEach(() => {
    prisma.$queryRaw.mockReset();
    cache.get.mockReset();
    cache.set.mockReset();
  });

  it('counts the people by country, keeps the count ten minutes, and gives a range for the countries chosen together', async () => {
    cache.get.mockResolvedValue(undefined);
    prisma.$queryRaw.mockResolvedValue([
      { country: 'ES', people: 3487n },
      { country: 'MX', people: 1503 },
      { country: null, people: 700 },
    ]);

    // 4,990 people: from 4,200 to 5,000, and the low end for app bundles
    // that read one figure, so they never say more people than there are.
    await expect(query.execute(5, 7, ['ES', 'MX'])).resolves.toEqual({
      peopleRange: { from: 4200, to: 5000 },
      people: 4200,
      maxShows: 3500,
    });
    expect(cache.set).toHaveBeenCalledWith(
      'promotions:audience-by-country:of-age-by-profile',
      { ES: 3487, MX: 1503, '': 700 },
      600_000,
    );
    // The count leaves out Test Accounts and people none of whose Profiles
    // is shown promoted posts, as the feed does; which people that is, is
    // proven against the database in test/promotion-audience.e2e-spec.ts.
    const sql = prisma.$queryRaw.mock.calls[0][0].join('');
    expect(sql).toContain('"isTestAccount" = false');
    expect(sql).toContain("'no_promoted_content' = ANY");
  });

  it('counts only people 18 or older by their date of birth, as the feed shows promotions', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-29T10:00:00Z'));
    try {
      cache.get.mockResolvedValue(undefined);
      prisma.$queryRaw.mockResolvedValue([]);

      await query.execute(5, 7);

      const [strings, ...values] = prisma.$queryRaw.mock.calls[0];
      const sql = strings.join('?');
      // No date of birth: never counted.
      expect(sql).toContain('u."dateOfBirth" IS NOT NULL');
      // Born before the bound: 18 or older today, the same people adAgeFrom
      // marks `ofAge`; someone born on 29 November 2008 turns 18 today.
      expect(sql).toMatch(/u\."dateOfBirth" < \?/);
      expect(values).toContainEqual(bornBeforeAge(18));
      expect(bornBeforeAge(18)).toEqual(new Date('2008-11-30T00:00:00Z'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the kept count instead of counting again; everywhere counts everyone', async () => {
    cache.get.mockResolvedValue({ ES: 3487, MX: 1503, '': 700 });

    await expect(query.execute(50, 30)).resolves.toEqual({
      peopleRange: { from: 4800, to: 5700 },
      people: 4800,
      maxShows: 150_000,
    });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('gives no range when a chosen country has few people, and still the most shows', async () => {
    cache.get.mockResolvedValue({ ES: 3487, AD: 2 });

    await expect(query.execute(5, 7, ['AD'])).resolves.toEqual({
      peopleRange: null,
      people: null,
      maxShows: 3500,
    });
    await expect(query.execute(5, 7, ['ES', 'AD'])).resolves.toEqual({
      peopleRange: null,
      people: null,
      maxShows: 3500,
    });
    await expect(query.execute(5, 7, ['ES'])).resolves.toEqual({
      peopleRange: { from: 2900, to: 3500 },
      people: 2900,
      maxShows: 3500,
    });
  });
});
