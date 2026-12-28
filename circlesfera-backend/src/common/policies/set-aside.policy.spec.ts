import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  notSetAsideProfileWhere,
  notSetAsideWhere,
  setAsideMark,
  stillSuggested,
} from './set-aside.policy.js';

const now = new Date('2026-10-28T12:00:00Z');

describe('what a viewer set aside', () => {
  const db = {
    feedMutedKeyword: { findMany: vi.fn() },
    post: { findMany: vi.fn() },
  };
  beforeEach(() => {
    vi.useFakeTimers({ now });
    db.feedMutedKeyword.findMany.mockReset().mockResolvedValue([]);
    db.post.findMany.mockReset().mockResolvedValue([]);
  });
  afterEach(() => vi.useRealTimers());

  it('leaves out who the viewer hid, and who they muted while the mute lasts', () => {
    expect(notSetAsideProfileWhere(['me'])).toEqual({
      feedHiddenByAuthors: { none: { profileId: { in: ['me'] } } },
      mutedBy: {
        none: {
          muterId: { in: ['me'] },
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
      },
    });
  });

  it('keeps their own posts, and of others those with none of their words', async () => {
    db.feedMutedKeyword.findMany.mockResolvedValue([
      { keyword: 'spoiler' },
      { keyword: '100%' },
    ]);

    expect(await notSetAsideWhere(db as never, 'me')).toEqual({
      OR: [
        { profileId: 'me' },
        {
          hiddenByUsers: { none: { profileId: 'me' } },
          profile: notSetAsideProfileWhere(['me']),
          AND: ['spoiler', '100\\%'].map((contains) => ({
            OR: [
              { caption: null },
              { NOT: { caption: { contains, mode: 'insensitive' } } },
            ],
          })),
        },
      ],
    });
    expect(db.feedMutedKeyword.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { profileId: 'me' } }),
    );
  });

  it('tells which posts of a kept list may still be suggested', async () => {
    db.post.findMany.mockResolvedValue([{ id: 'b' }]);

    expect(await stillSuggested(db as never, 'me', ['a', 'b'])).toEqual(
      new Set(['b']),
    );
    expect(db.post.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['a', 'b'] },
        AND: [await notSetAsideWhere(db as never, 'me')],
      },
      select: { id: true },
    });
  });

  it('names what they set aside, by themselves alone', async () => {
    const $queryRaw = vi.fn().mockResolvedValue([{ mark: 'abc' }]);
    expect(await setAsideMark({ $queryRaw } as never, 'me')).toBe('abc');
    expect($queryRaw.mock.calls[0].slice(1)).toEqual(['me', 'me', 'me', 'me']);
  });

  it('asks nothing of an empty list', async () => {
    expect(await stillSuggested(db as never, 'me', [])).toEqual(new Set());
    expect(db.post.findMany).not.toHaveBeenCalled();
  });
});
