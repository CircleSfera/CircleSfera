import { ErrorCode } from '@circlesfera/shared';
import type { LiveGuestStatus, Prisma } from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import { GUEST_PLACE_STATUSES } from './live-guest.policy.js';

/** The hosts whose lives are shown: not sanctioned, and with an account in use. */
export const HOST_SHOWN_WHERE = (): Prisma.ProfileWhereInput => ({
  isAccountBanned: false,
  OR: [{ suspendedUntil: null }, { suspendedUntil: { lt: new Date() } }],
  user: { isActive: true, deactivatedAt: null },
});

// A live's guests with a place, as a live answers them: those on air first,
// in the order they went on air, then those invited, in the order invited.
export const GUESTS_WITH_PLACE = {
  where: { status: { in: [...GUEST_PLACE_STATUSES] } },
  select: {
    profileId: true,
    status: true,
    profile: { select: { username: true, avatar: true } },
  },
  orderBy: [{ joinedAt: { sort: 'asc', nulls: 'last' } }, { invitedAt: 'asc' }],
} satisfies Prisma.LiveStream$guestsArgs;

// What anyone who may watch a live is told of it. The rest of its row is not
// theirs: the recording belongs to the host, and that staff ended it is
// between the host and them.
export const LIVE_ANSWER = {
  id: true,
  hostId: true,
  title: true,
  audience: true,
  status: true,
  viewerCount: true,
  startedAt: true,
  endedAt: true,
} satisfies Prisma.LiveStreamSelect;

export interface GuestRow {
  profileId: string;
  status: LiveGuestStatus;
  profile: { username: string; avatar: string | null };
}

/** One guest of a live, as the app is answered and told of it. */
export interface LiveGuestView {
  profileId: string;
  username: string;
  avatar: string | null;
  status: LiveGuestStatus;
}

export const guestView = (row: GuestRow): LiveGuestView => ({
  profileId: row.profileId,
  username: row.profile.username,
  avatar: row.profile.avatar,
  status: row.status,
});

export const streamNotFound = () =>
  AppException.NotFound(ErrorCode.STREAM_NOT_FOUND, 'Stream not found');
