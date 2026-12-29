import type { Prisma } from '@prisma/client';
import { isRunning } from '../common/policies/story-access.policy.js';
import { PUBLIC_PROFILE_SELECT } from '../common/selects/public-profile.select.js';

/** What a message carries of the story it shares, for whoever may see it. */
export const SHARED_STORY_INCLUDE = {
  include: { profile: { select: PUBLIC_PROFILE_SELECT } },
} satisfies Prisma.MessageInclude['story'];

/**
 * A story as the message that shares it carries it. A chat may stay open past
 * the story's end, and the app then closes its card by itself: one that is
 * sent although it had already ended (a highlight holds it, or it is the
 * reader's own) is marked, so that its card stays.
 */
export function sharedStory<Story extends { expiresAt: Date }>(
  story: Story,
): Story & { openAfterEnd: boolean } {
  return { ...story, openAfterEnd: !isRunning(story) };
}
