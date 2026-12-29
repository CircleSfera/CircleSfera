import { ErrorCode } from '@circlesfera/shared';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  type ModerationStatus,
  type Prisma,
  type ScheduledPostStatus,
  Visibility,
} from '@prisma/client';
import { blockedBetween, isBlockedEitherWay } from './block.policy.js';
import { isGone } from './removed-content.policy.js';

type StoryReader = Pick<
  Prisma.TransactionClient,
  | 'story'
  | 'follow'
  | 'closeFriend'
  | 'block'
  | 'highlightStory'
  | 'profile'
  | 'user'
>;
type AudienceReader = Omit<StoryReader, 'story'>;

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
 * A story takes votes and answers only while it lasts: one that ended and is
 * still seen in a highlight takes none.
 */
export function assertTakesAnswers(
  story: Pick<StoryAudience, 'expiresAt'>,
): void {
  if (!isRunning(story)) throw new BadRequestException('STORY_EXPIRED');
}

/**
 * The answer to whoever may not see a story, the same for every reason and
 * for a story that does not exist, so that none is revealed. Its code is what
 * the app words it by.
 */
export function storyNotFound(): NotFoundException {
  return new NotFoundException({
    errorCode: ErrorCode.STORY_NOT_FOUND,
    message: 'Story not found',
  });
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
  db: StoryReader,
  storyId: string,
  viewerProfileId: string,
): Promise<{ profileId: string; expiresAt: Date }> {
  return assertSees(db, storyId, viewerProfileId, 0);
}

/**
 * Whether a story may be reported: by whoever may see it, and for a while
 * after its end by whoever could see it until then. It opens nothing else.
 */
export function assertCanReportStory(
  db: StoryReader,
  storyId: string,
  reporterProfileId: string,
): Promise<{ profileId: string }> {
  return assertSees(db, storyId, reporterProfileId, REPORTABLE_AFTER_END_MS);
}

/** Whether a Profile may see a story already read: the rule of all of them. */
export function canSeeStory(
  db: AudienceReader,
  story: StoryAudience,
  viewerProfileId: string,
): Promise<boolean> {
  return sees(story, viewerProfileId, askedFacts(db), 0);
}

/**
 * Whether a Profile may see a story, or could if it had not ended: tells one
 * closed only by its end from one closed for any other reason.
 */
export function couldSeeStory(
  db: AudienceReader,
  story: StoryAudience,
  viewerProfileId: string,
): Promise<boolean> {
  return sees(story, viewerProfileId, askedFacts(db), Number.POSITIVE_INFINITY);
}

/**
 * Whether a story is only its author's to see now, whoever it is for: hidden
 * by moderation, still to be published, or ended with no highlight of its
 * author holding it. Not asked of a deleted one, which nobody is shown.
 */
export async function isAuthorOnlyStory(
  db: AudienceReader,
  story: StoryAudience,
): Promise<boolean> {
  return !(await isShown(story, askedFacts(db), 0));
}

/**
 * Which of these stories a Profile may see now, for a list of them (those
 * shared in a conversation), read at once. Each with whether it stays open to
 * that Profile past its end: its own, or one a highlight of its author holds.
 */
export async function openStories(
  db: StoryReader,
  viewerProfileId: string,
  storyIds: string[],
): Promise<Map<string, { openAfterEnd: boolean }>> {
  const open = new Map<string, { openAfterEnd: boolean }>();
  if (storyIds.length === 0) return open;
  const stories = await db.story.findMany({
    where: { id: { in: [...new Set(storyIds)] } },
    select: STORY_ACCESS_SELECT,
  });
  const facts = await readFacts(db, stories, [viewerProfileId]);
  for (const story of stories) {
    if (!(await sees(story, viewerProfileId, facts, 0))) continue;
    open.set(story.id, {
      openAfterEnd:
        story.profileId === viewerProfileId || (await facts.isHeld(story)),
    });
  }
  return open;
}

/**
 * Which of these Profiles may see a story, read at once, and whether it stays
 * open to all of them past its end: a highlight of its author holds it.
 */
export async function storyViewers(
  db: StoryReader,
  storyId: string,
  profileIds: string[],
): Promise<{ viewers: Set<string>; openAfterEnd: boolean }> {
  const viewers = new Set<string>();
  const story = await db.story.findUnique({
    where: { id: storyId },
    select: STORY_ACCESS_SELECT,
  });
  if (!story) return { viewers, openAfterEnd: false };
  const facts = await readFacts(db, [story], profileIds);
  for (const profileId of profileIds) {
    if (await sees(story, profileId, facts, 0)) viewers.add(profileId);
  }
  return { viewers, openAfterEnd: await facts.isHeld(story) };
}

// `keptFor`: how long after its end, in ms, a story still counts as shown.
async function assertSees(
  db: StoryReader,
  storyId: string,
  viewerProfileId: string,
  keptFor: number,
): Promise<{ profileId: string; expiresAt: Date }> {
  const story = await db.story.findUnique({
    where: { id: storyId },
    select: STORY_ACCESS_SELECT,
  });
  if (
    !story ||
    !(await sees(story, viewerProfileId, askedFacts(db), keptFor))
  ) {
    throw storyNotFound();
  }
  return { profileId: story.profileId, expiresAt: story.expiresAt };
}

// What the rule asks about a story and who looks at it.
type Answer = boolean | Promise<boolean>;
interface AudienceFacts {
  /** A highlight of its author holds it. */
  isHeld(story: StoryAudience): Answer;
  isBlocked(viewerProfileId: string, authorId: string): Answer;
  follows(viewerProfileId: string, authorId: string): Answer;
  isCloseFriend(viewerProfileId: string, authorId: string): Answer;
}

// Who sees a story: the only place it is decided.
async function sees(
  story: StoryAudience,
  viewerProfileId: string,
  facts: AudienceFacts,
  keptFor: number,
): Promise<boolean> {
  const { profileId: authorId } = story;
  // A story removed by moderation is kept for six months, and one its author
  // deleted waits in their Recently deleted: both are shown to nobody here,
  // the author included.
  if (isGone(story)) return false;
  if (authorId === viewerProfileId) return true;

  if (!(await isShown(story, facts, keptFor))) return false;
  if (await facts.isBlocked(viewerProfileId, authorId)) return false;
  if (
    story.profile?.privacyLevel === Visibility.PRIVATE &&
    !(await facts.follows(viewerProfileId, authorId))
  ) {
    return false;
  }
  return (
    !story.isCloseFriendsOnly ||
    (await facts.isCloseFriend(viewerProfileId, authorId))
  );
}

// Whether a story is shown to anyone besides its author, whoever it is for.
async function isShown(
  story: StoryAudience,
  facts: Pick<AudienceFacts, 'isHeld'>,
  keptFor: number,
): Promise<boolean> {
  // Hidden by moderation, or still to be published: its author's only.
  if (
    story.moderationStatus === 'HIDDEN' ||
    story.scheduledStatus === 'SCHEDULED' ||
    story.scheduledStatus === 'CANCELLED'
  ) {
    return false;
  }
  // Once it has ended, only a highlight of its author shows it to others.
  return isRunning(story, Date.now() - keptFor) || (await facts.isHeld(story));
}

// For one story and one viewer: each thing is looked up only if it is asked.
function askedFacts(db: AudienceReader): AudienceFacts {
  return {
    isHeld: async (story) => (await inHighlights(db, [story])).has(story.id),
    isBlocked: (viewerProfileId, authorId) =>
      isBlockedEitherWay(db, viewerProfileId, authorId),
    follows: async (viewerProfileId, authorId) => {
      const follow = await db.follow.findUnique({
        where: {
          followerId_followingId: {
            followerId: viewerProfileId,
            followingId: authorId,
          },
        },
        select: { status: true },
      });
      return follow?.status === 'ACCEPTED';
    },
    isCloseFriend: async (viewerProfileId, authorId) =>
      !!(await db.closeFriend.findUnique({
        where: {
          profileId_friendId: {
            profileId: authorId,
            friendId: viewerProfileId,
          },
        },
        select: { id: true },
      })),
  };
}

// For several stories or viewers: everything is read first, in one query each.
async function readFacts(
  db: AudienceReader,
  stories: StoryAudience[],
  viewerIds: string[],
): Promise<AudienceFacts> {
  const authorsOf = (some: StoryAudience[]) => [
    ...new Set(some.map((story) => story.profileId)),
  ];
  const authors = authorsOf(stories);
  const privateAuthors = authorsOf(
    stories.filter(
      (story) => story.profile?.privacyLevel === Visibility.PRIVATE,
    ),
  );
  const closeFriendsOf = authorsOf(
    stories.filter((story) => story.isCloseFriendsOnly),
  );
  const [held, isBlocked, follows, closeFriends] = await Promise.all([
    inHighlights(db, stories),
    blockedBetween(db, viewerIds, authors),
    privateAuthors.length === 0
      ? []
      : db.follow.findMany({
          where: {
            followerId: { in: viewerIds },
            followingId: { in: privateAuthors },
            status: 'ACCEPTED',
          },
          select: { followerId: true, followingId: true },
        }),
    closeFriendsOf.length === 0
      ? []
      : db.closeFriend.findMany({
          where: {
            profileId: { in: closeFriendsOf },
            friendId: { in: viewerIds },
          },
          select: { profileId: true, friendId: true },
        }),
  ]);
  const following = new Set(
    follows.map((row) => `${row.followerId} ${row.followingId}`),
  );
  const friends = new Set(
    closeFriends.map((row) => `${row.friendId} ${row.profileId}`),
  );
  return {
    isHeld: (story) => held.has(story.id),
    isBlocked,
    follows: (viewerId, authorId) => following.has(`${viewerId} ${authorId}`),
    isCloseFriend: (viewerId, authorId) =>
      friends.has(`${viewerId} ${authorId}`),
  };
}

// Of these stories, those in a highlight of their own author, in one query.
// It names the authors too, so that their highlights are read through their
// indexes and never every highlight there is.
async function inHighlights(
  db: Pick<Prisma.TransactionClient, 'highlightStory'>,
  stories: Array<Pick<StoryAudience, 'id' | 'profileId'>>,
): Promise<Set<string>> {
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
