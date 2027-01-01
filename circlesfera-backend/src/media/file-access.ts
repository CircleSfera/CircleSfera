import type { Visibility } from '@prisma/client';
import type { StoryAudience } from '../common/policies/story-access.policy.js';

/** What a file only staff see belongs to: each has its own permission. */
export type StaffArea = 'content' | 'live';

export interface PostLikeAccess {
  profileId: string;
  visibility: Visibility;
  profile?: { privacyLevel?: Visibility } | null;
  moderationStatus?: string;
}

// What decides whose a comment is to see within its post.
export interface CommentAccess {
  profileId: string;
  moderationStatus?: string;
  hiddenByWords?: boolean;
  awaitingApproval?: boolean;
}

// Kept back from others by the author of the post: their hidden words, or a
// restricted Profile that waits for their approval.
export function isKeptBack(comment?: CommentAccess | null): boolean {
  return !!comment && (!!comment.hiddenByWords || !!comment.awaitingApproval);
}

export interface MessageAccess {
  id: string;
  conversationId: string;
  senderId: string;
}

// What one row that names a file says of it: whose it is, and whether it lets
// the viewer have it. A story of someone else goes with its row.
export interface RowDecision {
  ownerId: string;
  granted: boolean;
  story?: StoryAudience;
  // Of what the Profile keeps to itself (a message, a collection, a draft, a
  // recording): whether that area is open to the team member who acts as it.
  // Closed, the row is no reason to show them the file.
  openToMember?: boolean;
}
