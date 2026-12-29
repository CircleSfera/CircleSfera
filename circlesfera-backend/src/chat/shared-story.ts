import type { Prisma } from '@prisma/client';
import { PUBLIC_PROFILE_SELECT } from '../common/selects/public-profile.select.js';

/**
 * What a message carries of the story it shares, for whoever may see it: what
 * its card shows, and what the viewer it opens needs. Never what moderation
 * or its author alone knows of it.
 */
export const SHARED_STORY = {
  select: {
    id: true,
    profileId: true,
    url: true,
    standardUrl: true,
    thumbnailUrl: true,
    // What is painted over a video until it is joined to it: part of what is
    // seen.
    overlayUrl: true,
    mediaType: true,
    isCloseFriendsOnly: true,
    createdAt: true,
    expiresAt: true,
    profile: { select: PUBLIC_PROFILE_SELECT },
  },
} satisfies Prisma.MessageInclude['story'];
