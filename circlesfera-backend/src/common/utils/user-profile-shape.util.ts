import type { PrismaService } from '../../prisma/prisma.service.js';

type ProfileSnippet = {
  username: string;
  avatar?: string | null;
  fullName?: string | null;
};

// Maps a Profile row to the legacy UI shape: `{ profile: { username } }`.
export function toAdminUser(profile: ProfileSnippet | null | undefined) {
  return profile
    ? {
        profile: {
          username: profile.username,
          avatar: profile.avatar ?? null,
          ...(profile.fullName !== undefined
            ? { fullName: profile.fullName }
            : {}),
        },
      }
    : null;
}

// The first Profile of an account, the oldest: the one shown where the account
// is shown as a whole. Without an order the database may give another each time.
export const FIRST_PROFILE_ORDER = [
  { createdAt: 'asc' as const },
  { id: 'asc' as const },
];

// Primary Profile.id for a User — Notification and Report FKs need this, not User.id.
export async function primaryProfileIdForUser(
  prisma: PrismaService,
  userId: string,
): Promise<string | undefined> {
  const profile = await prisma.profile.findFirst({
    where: { userId },
    select: { id: true },
    orderBy: FIRST_PROFILE_ORDER,
  });
  return profile?.id;
}

// Maps User.profiles[0] onto user.profile for list/detail UIs. The Profiles
// are read in FIRST_PROFILE_ORDER.
export function withPrimaryProfile<
  T extends { profiles?: ProfileSnippet[] | null },
>(user: T) {
  const primary = user.profiles?.[0] ?? null;
  const { profiles: _profiles, ...rest } = user;
  return {
    ...rest,
    profile: primary
      ? {
          username: primary.username,
          avatar: primary.avatar ?? null,
          ...(primary.fullName !== undefined
            ? { fullName: primary.fullName }
            : {}),
        }
      : null,
  };
}
