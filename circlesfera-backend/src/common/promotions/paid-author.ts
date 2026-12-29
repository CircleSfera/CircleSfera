import type { Prisma } from '@prisma/client';

/**
 * Whose posts and stories a person may be shown for money: the same when one is
 * chosen for them and when its view is charged. A public Profile in good
 * standing, of an open account, with no block either way with theirs, not muted
 * by it and not an advertiser the person hid.
 */
export const paidAuthorFor = (
  { userId, profileId }: { userId: string; profileId: string },
  now: Date,
) =>
  ({
    privacyLevel: 'PUBLIC',
    isAccountBanned: false,
    OR: [{ suspendedUntil: null }, { suspendedUntil: { lte: now } }],
    user: { isActive: true },
    blockedBy: { none: { blockerId: profileId } },
    blocking: { none: { blockedId: profileId } },
    // Whoever hides an advertiser is shown nothing it pays for.
    adsHiddenBy: { none: { userId } },
    // A mute that has ended no longer hides what the author pays for.
    mutedBy: {
      none: {
        muterId: profileId,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    },
  }) satisfies Prisma.ProfileWhereInput;
