import { SetMetadata } from '@nestjs/common';
import type { ProfileMemberRole } from '@prisma/client';
import {
  isKnownRole,
  type ProfileAction,
  roleAllows,
} from './profile-actions.js';

export const MEMBER_ALLOWED = 'team:memberAllowed';

// What opens a route to a session acting as a Profile the person works on as
// a team member:
// - 'session': keeping and leaving the session (any role);
// - 'browse': reading what anyone signed in may read (any role);
// - an action of the role table: only roles that allow it.
// A route without it is closed to member sessions.
export type MemberAccess = 'session' | 'browse' | ProfileAction;

export const MemberAllowed = (access: MemberAccess) =>
  SetMetadata(MEMBER_ALLOWED, access);

/**
 * Whether a role has what opens a route, or a stored file, to a member. Where
 * nothing opens it, it is closed to every role. A role the table does not
 * know may only keep and leave its session.
 */
export function memberMay(
  role: ProfileMemberRole,
  access: MemberAccess | null | undefined,
): boolean {
  if (!access) return false;
  if (access === 'session') return true;
  return access === 'browse' ? isKnownRole(role) : roleAllows(role, access);
}
