import { NotFoundException } from '@nestjs/common';
import {
  type ModerationStatus,
  type Prisma,
  type ScheduledPostStatus,
  Visibility,
} from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { isBlockedEitherWay, visibleToViewerWhere } from './block.policy.js';
import {
  isGone,
  NOT_REMOVED,
  SHOWN_STORY_STATUSES,
} from './removed-content.policy.js';

type PrismaReader = Pick<
  PrismaService,
  'story' | 'follow' | 'closeFriend' | 'block' | 'highlightStory'
>;

/** What decides who sees a story. */
export interface StoryAudience {
  id: string;
  profileId: string;
  expiresAt: Date;
  isCloseFriendsOnly: boolean;
  moderationStatus?: ModerationStatus | null;
  scheduledStatus?: ScheduledPostStatus | null;
  deletedAt?: Date | null;
  profile?: { privacyLevel?: Visibility } | null;
}

/** The fields of a story its access is decided on. */
export const STORY_ACCESS_SELECT = {
  id: true,
  profileId: true,
  expiresAt: true,
  isCloseFriendsOnly: true,
  moderationStatus: true,
  scheduledStatus: true,
  deletedAt: true,
  profile: { select: { privacyLevel: true } },
} satisfies Prisma.StorySelect;

/**
 * How long after its end a story can still be reported by whoever could see
 * it: it may still be on their screen, or be reported the day after.
 */
export const REPORTABLE_AFTER_END_MS = 24 * 60 * 60 * 1000;

/**
 * Whether a story is still being shown. One whose end is not known counts as
 * ended, so that a row read without it never opens anything.
 */
export function isRunning(
  story: Pick<StoryAudience, 'expiresAt'>,
  at = Date.now(),
): boolean {
  return story.expiresAt?.getTime() > at;
}

/**
 * Viewing, reacting to, answering or sharing a story requires the same access
 * as seeing it: not hidden or removed by moderation, no block either way, a
 * follow for private accounts, close-friend membership for
 * close-friends-only stories, and, once it has ended, a highlight of its
 * author that holds it. Every denial answers NotFound so restrictions are
 * never revealed. Answers the author and when the story ends.
 */
export function assertCanAccessStory(
  prisma: PrismaReader,
  storyId: string,
  viewerProfileId: string,
): Promise<{ profileId: string; expiresAt: Date }> {
  return assertSees(prisma, storyId, viewerProfileId, 0);
}

/**
 * Whether a story may be reported: by whoever may see it, and for a while
 * after its end by whoever could see it until then. It opens nothing else.
 */
export function assertCanReportStory(
  prisma: PrismaReader,
  storyId: string,
  reporterProfileId: string,
): Promise<{ profileId: string }> {
  return assertSees(
    prisma,
    storyId,
    reporterProfileId,
    REPORTABLE_AFTER_END_MS,
  );
}

/** Whether a Profile may see a story already read: the rule of all of them. */
export function canSeeStory(
  prisma: Omit<PrismaReader, 'story'>,
  story: StoryAudience,
  viewerProfileId: string,
): Promise<boolean> {
  return sees(prisma, story, viewerProfileId, 0);
}

/**
 * Which of these stories the viewer may see now, for a list that already read
 * them (stories shared in a conversation): the rule of canSeeStory, asked for
 * all of them at once.
 */
export async function openStoryIds(
  db: Parameters<typeof visibleToViewerWhere>[0] &
    Pick<Prisma.TransactionClient, 'story' | 'highlightStory'>,
  viewerProfileId: string,
  storyIds: string[],
): Promise<Set<string>> {
  if (storyIds.length === 0) return new Set();
  const stories = await db.story.findMany({
    where: {
      id: { in: [...new Set(storyIds)] },
      AND: [NOT_REMOVED, await audienceWhere(db, viewerProfileId)],
    },
    select: { id: true, profileId: true, expiresAt: true },
  });
  const ofOthersEnded = stories.filter(
    (story) => story.profileId !== viewerProfileId && !isRunning(story),
  );
  const highlighted = await inHighlights(db, ofOthersEnded);
  return new Set(
    stories
      .filter(
        (story) => !ofOthersEnded.includes(story) || highlighted.has(story.id),
      )
      .map(({ id }) => id),
  );
}

// `keptFor`: how long after its end, in ms, a story still counts as shown.
async function assertSees(
  prisma: PrismaReader,
  storyId: string,
  viewerProfileId: string,
  keptFor: number,
): Promise<{ profileId: string; expiresAt: Date }> {
  const story = await prisma.story.findUnique({
    where: { id: storyId },
    select: STORY_ACCESS_SELECT,
  });
  if (!story || !(await sees(prisma, story, viewerProfileId, keptFor))) {
    throw new NotFoundException('Story not found');
  }
  return { profileId: story.profileId, expiresAt: story.expiresAt };
}

async function sees(
  prisma: Omit<PrismaReader, 'story'>,
  story: StoryAudience,
  viewerProfileId: string,
  keptFor: number,
): Promise<boolean> {
  // A story removed by moderation is kept for six months, and one its author
  // deleted waits in their Recently deleted: both are shown to nobody here,
  // the author included.
  if (isGone(story)) return false;
  if (story.profileId === viewerProfileId) return true;

  // Hidden by moderation, or still to be published: its author's only.
  if (
    story.moderationStatus === 'HIDDEN' ||
    story.scheduledStatus === 'SCHEDULED' ||
    story.scheduledStatus === 'CANCELLED'
  ) {
    return false;
  }

  // Once it has ended, only a highlight of its author shows it to others.
  if (
    !isRunning(story, Date.now() - keptFor) &&
    !(await inHighlights(prisma, [story])).has(story.id)
  ) {
    return false;
  }

  if (
    await isBlockedEitherWay(
      prisma as PrismaService,
      viewerProfileId,
      story.profileId,
    )
  ) {
    return false;
  }

  if (story.profile?.privacyLevel === Visibility.PRIVATE) {
    const follow = await prisma.follow.findUnique({
      where: {
        followerId_followingId: {
          followerId: viewerProfileId,
          followingId: story.profileId,
        },
      },
      select: { status: true },
    });
    if (follow?.status !== 'ACCEPTED') return false;
  }

  if (story.isCloseFriendsOnly) {
    const closeFriend = await prisma.closeFriend.findUnique({
      where: {
        profileId_friendId: {
          profileId: story.profileId,
          friendId: viewerProfileId,
        },
      },
      select: { id: true },
    });
    if (!closeFriend) return false;
  }
  return true;
}

// Of these stories, those in a highlight of their own author, in one query.
// It names the authors too, so that their highlights are read through their
// indexes and never every highlight there is.
async function inHighlights(
  db: Pick<Prisma.TransactionClient, 'highlightStory'>,
  stories: Array<Pick<StoryAudience, 'id' | 'profileId'>>,
): Promise<Set<string>> {
  if (stories.length === 0) return new Set();
  const authorOf = new Map(stories.map((story) => [story.id, story.profileId]));
  const held = await db.highlightStory.findMany({
    where: {
      storyId: { in: [...authorOf.keys()] },
      highlight: { profileId: { in: [...new Set(authorOf.values())] } },
    },
    select: { storyId: true, highlight: { select: { profileId: true } } },
  });
  return new Set(
    held
      .filter((row) => authorOf.get(row.storyId) === row.highlight.profileId)
      .map((row) => row.storyId),
  );
}

// Who a story is for, as a filter on many of them at once: the same as `sees`
// but for its end, which is decided apart. Removed and deleted ones are left
// to the caller (NOT_REMOVED).
async function audienceWhere(
  db: Parameters<typeof visibleToViewerWhere>[0],
  viewerProfileId: string,
): Promise<Prisma.StoryWhereInput> {
  return {
    OR: [
      { profileId: viewerProfileId },
      {
        moderationStatus: SHOWN_STORY_STATUSES,
        scheduledStatus: 'PUBLISHED',
        profile: {
          AND: [
            await visibleToViewerWhere(db, viewerProfileId),
            {
              OR: [
                { privacyLevel: { not: Visibility.PRIVATE } },
                {
                  followers: {
                    some: { followerId: viewerProfileId, status: 'ACCEPTED' },
                  },
                },
              ],
            },
          ],
        },
        OR: [
          { isCloseFriendsOnly: false },
          {
            profile: { closeFriends: { some: { friendId: viewerProfileId } } },
          },
        ],
      },
    ],
  };
}
