import type { ProfileMemberRole } from '@prisma/client';
import { type MemberAccess, memberMay } from './member-allowed.decorator.js';

// What a stored file is of, for a session acting as a Profile the person
// works on as a team member, and what opens it: the limit the routes that show
// it have (@MemberAllowed). The one definition of it: a file is never open to
// a member by belonging to the Profile, only by what it is of. Null is closed
// to every role.
export const MEMBER_FILE_ACCESS = {
  // What anyone signed in as the Profile sees of others and of itself: posts,
  // frames, stories running or in a highlight, comments, the pictures and
  // covers of Profiles and highlights, and the music of a post.
  shown: 'browse',
  // What only its author sees: archived, scheduled, in Recently deleted,
  // hidden by moderation, or a story that ended.
  authorOnly: 'content.manage',
  // Comments the author of the post keeps back from others.
  heldComments: 'comments.answer',
  // Uploaded to be published, with nothing using it yet.
  uploaded: 'content.manage',
  // Files, voice notes and pictures of conversations.
  messages: null,
  // The covers of the Profile's collections of saved posts.
  collections: null,
  // The media and the clips of studio drafts.
  drafts: null,
  // Recordings of lives still in the host's archive.
  recordings: null,
} as const satisfies Record<string, MemberAccess | null>;

export type MemberFileArea = keyof typeof MEMBER_FILE_ACCESS;

/**
 * Whether a session may have the files of an area. One with no role is the
 * person's on a Profile of their own, or staff's: this closes nothing to it.
 */
export function isFileAreaOpen(
  memberRole: ProfileMemberRole | null,
  area: MemberFileArea,
): boolean {
  return memberRole === null || memberMay(memberRole, MEMBER_FILE_ACCESS[area]);
}
