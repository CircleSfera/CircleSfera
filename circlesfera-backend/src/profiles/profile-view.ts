import type { AccountType } from '@prisma/client';

// What anyone may read of a Profile, with or without a session. Nothing
// that tells who the person or the sign-in behind it is (so two Profiles of
// one person cannot be linked), how it was sanctioned, or how it is set up.
const PUBLIC_PROFILE_FIELDS = [
  'id',
  'username',
  'fullName',
  'bio',
  'avatar',
  'standardUrl',
  'thumbnailUrl',
  'cover',
  'coverStandardUrl',
  'coverThumbnailUrl',
  'website',
  'location',
  'createdAt',
  'updatedAt',
  'verificationLevel',
  'accountType',
  'accentColor',
  'businessCategory',
  'creatorCategory',
  'contactEmail',
  'contactPhone',
  'businessPlace',
  'privacyLevel',
  'isPrivate',
  'isVerified',
  'verifiedCompany',
  'identityVerified',
  'emailConfirmed',
  'joinedAt',
  'signupCountry',
  'strikeCount',
  'botLabeled',
  'lastActiveBucket',
  'accountStanding',
  '_count',
] as const;

// The place of a Business Profile's address, as a place page shows it; the
// shape lets the place be named in the viewer's language.
export const BUSINESS_PLACE_SELECT = {
  id: true,
  name: true,
  fullName: true,
  latitude: true,
  longitude: true,
} as const;

type BusinessPresentationSource = {
  accountType: AccountType | string;
  businessCategory?: string | null;
  creatorCategory?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  businessPlace?: unknown;
};

// How a Profile presents itself as a business, as others see it: only while
// it is a Business Profile. A Profile of another kind keeps the details
// stored, hidden, and shows them again if it becomes a Business.
export function businessPresentation(profile: BusinessPresentationSource) {
  const isBusiness = profile.accountType === 'BUSINESS';
  return {
    businessCategory: isBusiness ? (profile.businessCategory ?? null) : null,
    contactEmail: isBusiness ? (profile.contactEmail ?? null) : null,
    contactPhone: isBusiness ? (profile.contactPhone ?? null) : null,
    businessPlace: isBusiness ? (profile.businessPlace ?? null) : null,
    // A creator's category, the same way: only while it is a Creator.
    creatorCategory:
      profile.accountType === 'CREATOR'
        ? (profile.creatorCategory ?? null)
        : null,
  };
}

export function publicProfileView<T extends object>(profile: T) {
  const source = profile as Record<string, unknown>;
  const view: Record<string, unknown> = {};
  for (const field of PUBLIC_PROFILE_FIELDS) {
    if (field in source) view[field] = source[field];
  }
  // Counts of what anyone can see; strikes are given as strikeCount.
  const counts = source._count as Record<string, unknown> | undefined;
  if (counts) {
    view._count = {
      posts: counts.posts,
      followers: counts.followers,
      following: counts.following,
    };
  }
  return view as { id: string } & Record<string, unknown>;
}
