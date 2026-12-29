import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertCanAccessStory,
  assertCanReportStory,
  assertTakesAnswers,
  couldSeeStory,
  isAuthorOnlyStory,
  isRunning,
  openStories,
  REPORTABLE_AFTER_END_MS,
  storyViewers,
} from './story-access.policy.js';

describe('assertCanAccessStory', () => {
  const expiresAt = new Date(Date.now() + 3_600_000);
  const endedAgo = (ms: number) => new Date(Date.now() - ms);
  const prisma = {
    story: { findUnique: vi.fn(), findMany: vi.fn() },
    follow: { findUnique: vi.fn(), findMany: vi.fn() },
    closeFriend: { findUnique: vi.fn(), findMany: vi.fn() },
    block: { findFirst: vi.fn(), findMany: vi.fn() },
    highlightStory: { findMany: vi.fn() },
    // Who is a Test Account: nobody here.
    user: { findMany: vi.fn() },
  };
  const story = (over = {}) => ({
    id: 's1',
    profileId: 'author',
    expiresAt,
    isCloseFriendsOnly: false,
    moderationStatus: 'VISIBLE',
    scheduledStatus: 'PUBLISHED',
    profile: { privacyLevel: 'PUBLIC' },
    ...over,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.block.findFirst.mockResolvedValue(null);
    prisma.block.findMany.mockResolvedValue([]);
    prisma.user.findMany.mockResolvedValue([]);
    prisma.highlightStory.findMany.mockResolvedValue([]);
  });

  it('a visible public story is seen by anyone not blocked', async () => {
    prisma.story.findUnique.mockResolvedValue(story());

    await expect(
      assertCanAccessStory(prisma as never, 's1', 'viewer'),
    ).resolves.toEqual({ profileId: 'author', expiresAt });
  });

  it('is only its author’s while hidden, still to be published, or ended with no highlight of theirs', async () => {
    const db = prisma as never;
    const asked = (over = {}) => isAuthorOnlyStory(db, story(over) as never);
    const ended = { expiresAt: endedAgo(1000) };

    expect(await asked()).toBe(false);
    // Whoever it is for: close friends see it too.
    expect(await asked({ isCloseFriendsOnly: true })).toBe(false);
    expect(await asked({ moderationStatus: 'HIDDEN' })).toBe(true);
    expect(await asked({ scheduledStatus: 'SCHEDULED' })).toBe(true);
    expect(await asked(ended)).toBe(true);
    prisma.highlightStory.findMany.mockResolvedValue([
      { storyId: 's1', highlight: { profileId: 'author' } },
    ]);
    expect(await asked(ended)).toBe(false);
  });

  it('a story hidden or removed by moderation is not found for others', async () => {
    for (const moderationStatus of ['HIDDEN', 'REMOVED']) {
      prisma.story.findUnique.mockResolvedValueOnce(
        story({ moderationStatus }),
      );
      await expect(
        assertCanAccessStory(prisma as never, 's1', 'viewer'),
      ).rejects.toThrow(NotFoundException);
    }
  });

  it('a story still to be published is found by its author only', async () => {
    for (const scheduledStatus of ['SCHEDULED', 'CANCELLED']) {
      prisma.story.findUnique.mockResolvedValue(story({ scheduledStatus }));
      await expect(
        assertCanAccessStory(prisma as never, 's1', 'viewer'),
      ).rejects.toThrow(NotFoundException);
      await expect(
        assertCanAccessStory(prisma as never, 's1', 'author'),
      ).resolves.toEqual({ profileId: 'author', expiresAt });
    }
  });

  it('its author still reaches a hidden story', async () => {
    prisma.story.findUnique.mockResolvedValue(
      story({ moderationStatus: 'HIDDEN' }),
    );

    await expect(
      assertCanAccessStory(prisma as never, 's1', 'author'),
    ).resolves.toEqual({ profileId: 'author', expiresAt });
  });

  it('a removed story is kept for its six months and found by nobody, its author included', async () => {
    prisma.story.findUnique.mockResolvedValue(
      story({ moderationStatus: 'REMOVED' }),
    );

    for (const viewer of ['author', 'viewer']) {
      await expect(
        assertCanAccessStory(prisma as never, 's1', viewer),
      ).rejects.toThrow(NotFoundException);
    }
  });

  it('a story its author deleted is found by nobody, its author included', async () => {
    prisma.story.findUnique.mockResolvedValue(
      story({ moderationStatus: 'VISIBLE', deletedAt: new Date() }),
    );

    for (const viewer of ['author', 'viewer']) {
      await expect(
        assertCanAccessStory(prisma as never, 's1', viewer),
      ).rejects.toThrow(NotFoundException);
    }
  });

  it('a flagged story waiting for review stays visible', async () => {
    prisma.story.findUnique.mockResolvedValue(
      story({ moderationStatus: 'FLAGGED' }),
    );

    await expect(
      assertCanAccessStory(prisma as never, 's1', 'viewer'),
    ).resolves.toBeDefined();
  });

  it('an unknown story, a private account not followed and close friends only are not found', async () => {
    prisma.story.findUnique.mockResolvedValueOnce(null);
    await expect(
      assertCanAccessStory(prisma as never, 'missing', 'viewer'),
    ).rejects.toThrow(NotFoundException);

    prisma.story.findUnique.mockResolvedValueOnce(
      story({ profile: { privacyLevel: 'PRIVATE' } }),
    );
    prisma.follow.findUnique.mockResolvedValueOnce(null);
    await expect(
      assertCanAccessStory(prisma as never, 's1', 'viewer'),
    ).rejects.toThrow(NotFoundException);

    prisma.story.findUnique.mockResolvedValueOnce(
      story({ isCloseFriendsOnly: true }),
    );
    prisma.closeFriend.findUnique.mockResolvedValueOnce(null);
    await expect(
      assertCanAccessStory(prisma as never, 's1', 'viewer'),
    ).rejects.toThrow(NotFoundException);
  });

  describe('once it has ended', () => {
    const held = (by: string, storyId = 's1') => ({
      storyId,
      highlight: { profileId: by },
    });
    const sees = (viewer: string) =>
      assertCanAccessStory(prisma as never, 's1', viewer).then(
        () => true,
        () => false,
      );

    beforeEach(() => {
      prisma.story.findUnique.mockResolvedValue(
        story({ expiresAt: endedAgo(1) }),
      );
    });

    it('is found by its author, with nothing more asked, and by nobody else', async () => {
      expect(await sees('author')).toBe(true);
      expect(prisma.highlightStory.findMany).not.toHaveBeenCalled();
      expect(await sees('viewer')).toBe(false);
    });

    it('is found by whoever it is for while a highlight of its author holds it', async () => {
      prisma.highlightStory.findMany.mockResolvedValue([held('author')]);
      expect(await sees('viewer')).toBe(true);
      expect(prisma.highlightStory.findMany).toHaveBeenLastCalledWith({
        where: {
          storyId: { in: ['s1'] },
          highlight: { profileId: { in: ['author'] } },
        },
        select: { storyId: true, highlight: { select: { profileId: true } } },
      });

      prisma.block.findFirst.mockResolvedValueOnce({ id: 'b' });
      expect(await sees('viewer')).toBe(false);
      prisma.story.findUnique.mockResolvedValue(
        story({ expiresAt: endedAgo(1), isCloseFriendsOnly: true }),
      );
      expect(await sees('viewer')).toBe(false);

      // Taken off it, or the highlight deleted.
      prisma.story.findUnique.mockResolvedValue(
        story({ expiresAt: endedAgo(1) }),
      );
      prisma.highlightStory.findMany.mockResolvedValue([]);
      expect(await sees('viewer')).toBe(false);
    });

    it('is not opened by a highlight of someone else', async () => {
      prisma.highlightStory.findMany.mockResolvedValue([held('other')]);
      expect(await sees('viewer')).toBe(false);
    });

    it('counts as ended when its end was not read', () => {
      expect(isRunning({} as never)).toBe(false);
    });

    it('is still reported by whoever it was for, for a while', async () => {
      const reports = (viewer = 'viewer') =>
        assertCanReportStory(prisma as never, 's1', viewer).then(
          ({ profileId }) => profileId,
          () => null,
        );
      expect(await reports()).toBe('author');
      expect(prisma.highlightStory.findMany).not.toHaveBeenCalled();

      prisma.block.findFirst.mockResolvedValueOnce({ id: 'b' });
      expect(await reports()).toBeNull();
      prisma.story.findUnique.mockResolvedValue(
        story({ expiresAt: endedAgo(1), isCloseFriendsOnly: true }),
      );
      expect(await reports()).toBeNull();

      prisma.story.findUnique.mockResolvedValue(
        story({ expiresAt: endedAgo(REPORTABLE_AFTER_END_MS + 1000) }),
      );
      expect(await reports()).toBeNull();
      prisma.highlightStory.findMany.mockResolvedValue([held('author')]);
      expect(await reports()).toBe('author');
    });

    it('is told apart from one closed for another reason', async () => {
      const could = (over = {}) =>
        couldSeeStory(
          prisma as never,
          story({ expiresAt: endedAgo(1), ...over }) as never,
          'viewer',
        );
      expect(await could()).toBe(true);
      expect(await could({ moderationStatus: 'HIDDEN' })).toBe(false);
      expect(await could({ isCloseFriendsOnly: true })).toBe(false);
      prisma.block.findFirst.mockResolvedValueOnce({ id: 'b' });
      expect(await could()).toBe(false);
    });

    it('takes no vote or answer', () => {
      expect(() => assertTakesAnswers({ expiresAt })).not.toThrow();
      expect(() => assertTakesAnswers({ expiresAt: endedAgo(1) })).toThrow(
        'STORY_EXPIRED',
      );
    });
  });

  it('answers the same, with the code the app words it by, for any reason', async () => {
    const refused: unknown[] = [];
    for (const found of [
      null,
      story({ moderationStatus: 'HIDDEN' }),
      story({ isCloseFriendsOnly: true }),
      story({ expiresAt: endedAgo(1) }),
    ]) {
      prisma.story.findUnique.mockResolvedValue(found);
      await assertCanAccessStory(prisma as never, 's1', 'viewer').catch(
        (error: NotFoundException) => refused.push(error.getResponse()),
      );
    }
    expect(refused).toEqual(
      Array(4).fill({
        errorCode: 'STORY_NOT_FOUND',
        message: 'Story not found',
      }),
    );
  });

  describe('for many at once, with one read of each thing', () => {
    const held = (storyId: string) => ({
      storyId,
      highlight: { profileId: 'author' },
    });
    const readOnce = () => {
      for (const read of [
        prisma.highlightStory.findMany,
        prisma.block.findMany,
        prisma.follow.findMany,
        prisma.closeFriend.findMany,
      ]) {
        expect(read).toHaveBeenCalledOnce();
      }
      expect(prisma.block.findFirst).not.toHaveBeenCalled();
      expect(prisma.follow.findUnique).not.toHaveBeenCalled();
      expect(prisma.closeFriend.findUnique).not.toHaveBeenCalled();
    };

    it('tells which stories a Profile may see, and which stay open past their end', async () => {
      const ended = { expiresAt: endedAgo(1) };
      const isPrivate = { profile: { privacyLevel: 'PRIVATE' } };
      prisma.story.findMany.mockResolvedValue([
        story({ id: 'running' }),
        story({ id: 'running-held' }),
        story({ id: 'mine', profileId: 'viewer' }),
        story({ id: 'ended', ...ended }),
        story({ id: 'held', ...ended }),
        story({ id: 'followed', profileId: 'followed', ...isPrivate }),
        story({ id: 'not-followed', profileId: 'private', ...isPrivate }),
        story({ id: 'friends', profileId: 'pal', isCloseFriendsOnly: true }),
        story({ id: 'not-friends', isCloseFriendsOnly: true }),
        story({ id: 'blocked', profileId: 'blocked' }),
      ]);
      prisma.highlightStory.findMany.mockResolvedValue([
        held('held'),
        held('running-held'),
      ]);
      prisma.follow.findMany.mockResolvedValue([
        { followerId: 'viewer', followingId: 'followed' },
      ]);
      prisma.closeFriend.findMany.mockResolvedValue([
        { profileId: 'pal', friendId: 'viewer' },
      ]);
      prisma.block.findMany.mockResolvedValue([
        { blockerId: 'blocked', blockedId: 'viewer' },
      ]);

      const asked = ['running', 'mine', 'held', 'held', 'gone'];
      const open = await openStories(prisma as never, 'viewer', asked);

      expect(
        [...open].map(([id, { openAfterEnd }]) => [id, openAfterEnd]),
      ).toEqual([
        ['running', false],
        ['running-held', true],
        ['mine', true],
        ['held', true],
        ['followed', false],
        ['friends', false],
      ]);
      expect(prisma.story.findMany).toHaveBeenCalledOnce();
      expect(prisma.story.findMany.mock.calls[0][0].where.id.in).toEqual([
        ...new Set(asked),
      ]);
      readOnce();
      expect(prisma.follow.findMany.mock.calls[0][0].where).toEqual({
        followerId: { in: ['viewer'] },
        followingId: { in: ['followed', 'private'] },
        status: 'ACCEPTED',
      });
    });

    it('asks nothing for no story', async () => {
      const open = await openStories(prisma as never, 'viewer', []);
      expect(open.size).toBe(0);
      expect(prisma.story.findMany).not.toHaveBeenCalled();
    });

    it('tells which Profiles may see a story', async () => {
      prisma.story.findUnique.mockResolvedValue(
        story({
          isCloseFriendsOnly: true,
          profile: { privacyLevel: 'PRIVATE' },
        }),
      );
      const all = ['author', 'both', 'follower', 'friend', 'blocked'];
      prisma.follow.findMany.mockResolvedValue(
        ['both', 'follower', 'blocked'].map((followerId) => ({
          followerId,
          followingId: 'author',
        })),
      );
      prisma.closeFriend.findMany.mockResolvedValue(
        ['both', 'friend', 'blocked'].map((friendId) => ({
          profileId: 'author',
          friendId,
        })),
      );
      prisma.block.findMany.mockResolvedValue([
        { blockerId: 'author', blockedId: 'blocked' },
      ]);

      const seen = await storyViewers(prisma as never, 's1', all);

      expect([...seen.viewers]).toEqual(['author', 'both']);
      expect(seen.openAfterEnd).toBe(false);
      expect(prisma.story.findUnique).toHaveBeenCalledOnce();
      readOnce();

      prisma.highlightStory.findMany.mockResolvedValue([held('s1')]);
      expect(await storyViewers(prisma as never, 's1', all)).toMatchObject({
        openAfterEnd: true,
      });
    });

    it('finds nobody for a story that is not there', async () => {
      prisma.story.findUnique.mockResolvedValue(null);
      expect(await storyViewers(prisma as never, 'x', ['viewer'])).toEqual({
        viewers: new Set(),
        openAfterEnd: false,
      });
    });
  });
});
