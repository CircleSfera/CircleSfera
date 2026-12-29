import { NotFoundException } from '@nestjs/common';
import {
  type ModerationStatus,
  type ScheduledPostStatus,
  Visibility,
} from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { isBlockedEitherWay } from './block.policy.js';
import { isGone } from './removed-content.policy.js';

type PrismaReader = Pick<
  PrismaService,
  'story' | 'follow' | 'closeFriend' | 'block'
>;

/** What decides who sees a story. */
export interface StoryAudience {
  profileId: string;
  isCloseFriendsOnly: boolean;
  moderationStatus?: ModerationStatus | null;
  scheduledStatus?: ScheduledPostStatus | null;
  deletedAt?: Date | null;
  profile?: { privacyLevel?: Visibility } | null;
}

/**
 * Viewing, reacting to, answering or sharing a story requires the same access
 * as seeing it: not hidden or removed by moderation, no block either way, a
 * follow for private accounts, and close-friend membership for
 * close-friends-only stories. Every denial answers NotFound so restrictions
 * are never revealed. Answers the author and when the story ends.
 */
export async function assertCanAccessStory(
  prisma: PrismaReader,
  storyId: string,
  viewerProfileId: string,
): Promise<{ profileId: string; expiresAt: Date }> {
  const story = await prisma.story.findUnique({
    where: { id: storyId },
    select: {
      profileId: true,
      expiresAt: true,
      isCloseFriendsOnly: true,
      moderationStatus: true,
      scheduledStatus: true,
      deletedAt: true,
      profile: { select: { privacyLevel: true } },
    },
  });
  if (!story || !(await canSeeStory(prisma, story, viewerProfileId))) {
    throw new NotFoundException('Story not found');
  }
  return { profileId: story.profileId, expiresAt: story.expiresAt };
}

/** Whether a Profile may see a story already read: the rule of all of them. */
export async function canSeeStory(
  prisma: Omit<PrismaReader, 'story'>,
  story: StoryAudience,
  viewerProfileId: string,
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
