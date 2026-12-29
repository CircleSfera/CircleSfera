import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { isNew, rankingReasons, tasteOf } from './ranking-reasons.js';

describe('rankingReasons', () => {
  it.each([
    [{}, []],
    [{ socialWeight: 1, similarity: 0.65, performanceScore: 20 }, []],
    [{ socialWeight: 1.5 }, ['following']],
    [{ socialWeight: 2 }, ['close_friend']],
    [
      { socialWeight: 1.5, similarity: 0.7, performanceScore: 21 },
      ['following', 'interest', 'popular'],
    ],
    // As the database may answer them.
    [
      { socialWeight: new Prisma.Decimal('1.5'), similarity: null },
      ['following'],
    ],
  ])('says of %j what it is ranked by, the strongest first', (of, expected) => {
    expect(rankingReasons(of)).toEqual(expected);
  });
});

describe('isNew', () => {
  it('is so for two days', () => {
    const hoursAgo = (hours: number) =>
      new Date(Date.now() - hours * 3_600_000);
    expect(isNew(hoursAgo(47))).toBe(true);
    expect(isNew(hoursAgo(47).toISOString())).toBe(true);
    expect(isNew(hoursAgo(49))).toBe(false);
  });
});

describe('tasteOf', () => {
  const db = { like: { findMany: vi.fn() }, $queryRaw: vi.fn() };

  it('is the average of the latest posts the viewer liked', async () => {
    db.like.findMany.mockResolvedValueOnce([{ postId: 'a' }, { postId: 'b' }]);
    db.$queryRaw.mockResolvedValueOnce([{ taste: '[0.5]' }]);

    expect(await tasteOf(db as never, 'viewer')).toBe('[0.5]');
    expect(db.like.findMany).toHaveBeenCalledWith({
      where: { profileId: 'viewer' },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { postId: true },
    });
    const [sql, ids] = db.$queryRaw.mock.calls[0];
    expect(sql.join('')).toContain('AVG(pe.vector)');
    expect(ids).toEqual(['a', 'b']);
  });

  it('is nothing without likes, or while no post they liked has a vector', async () => {
    db.like.findMany.mockResolvedValueOnce([]);
    expect(await tasteOf(db as never, 'viewer')).toBeNull();

    db.like.findMany.mockResolvedValue([{ postId: 'a' }]);
    db.$queryRaw.mockResolvedValueOnce([{ taste: null }]);
    expect(await tasteOf(db as never, 'viewer')).toBeNull();
    db.$queryRaw.mockResolvedValueOnce([]);
    expect(await tasteOf(db as never, 'viewer')).toBeNull();
  });
});
