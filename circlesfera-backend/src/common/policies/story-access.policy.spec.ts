import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertCanAccessStory,
  assertCanReportStory,
  isRunning,
  openStoryIds,
  REPORTABLE_AFTER_END_MS,
} from './story-access.policy.js';

describe('assertCanAccessStory', () => {
  const expiresAt = new Date(Date.now() + 3_600_000);
  const endedAgo = (ms: number) => new Date(Date.now() - ms);
  const prisma = {
    story: { findUnique: vi.fn(), findMany: vi.fn() },
    follow: { findUnique: vi.fn() },
    closeFriend: { findUnique: vi.fn() },
    block: { findFirst: vi.fn() },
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
    prisma.user.findMany.mockResolvedValue([]);
    prisma.highlightStory.findMany.mockResolvedValue([]);
  });

  it('a visible public story is seen by anyone not blocked', async () => {
    prisma.story.findUnique.mockResolvedValue(story());

    await expect(
      assertCanAccessStory(prisma as never, 's1', 'viewer'),
    ).resolves.toEqual({ profileId: 'author', expiresAt });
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

    it('is told for many stories at once with one look at the highlights', async () => {
      const row = (id: string, over = {}) => ({
        id,
        profileId: 'author',
        expiresAt: endedAgo(1),
        ...over,
      });
      prisma.story.findMany.mockResolvedValue([
        row('running', { expiresAt }),
        row('mine', { profileId: 'viewer' }),
        row('ended'),
        row('held'),
      ]);
      prisma.highlightStory.findMany.mockResolvedValue([
        held('author', 'held'),
      ]);

      const asked = ['running', 'mine', 'ended', 'held', 'held', 'gone'];
      const open = await openStoryIds(prisma as never, 'viewer', asked);

      expect([...open]).toEqual(['running', 'mine', 'held']);
      expect(prisma.story.findMany).toHaveBeenCalledOnce();
      const [{ where }] = prisma.story.findMany.mock.calls[0];
      expect(where.id.in).toEqual([...new Set(asked)]);
      expect(prisma.highlightStory.findMany).toHaveBeenCalledOnce();
      expect(
        prisma.highlightStory.findMany.mock.calls[0][0].where.storyId.in,
      ).toEqual(['ended', 'held']);
    });

    it('looks at no highlight when none of them ended', async () => {
      prisma.story.findMany.mockResolvedValue([
        { id: 'running', profileId: 'author', expiresAt },
      ]);
      const open = await openStoryIds(prisma as never, 'viewer', ['running']);
      expect([...open]).toEqual(['running']);
      expect(prisma.highlightStory.findMany).not.toHaveBeenCalled();
    });

    it('asks nothing for no story', async () => {
      const open = await openStoryIds(prisma as never, 'viewer', []);
      expect(open.size).toBe(0);
      expect(prisma.story.findMany).not.toHaveBeenCalled();
    });
  });
});
