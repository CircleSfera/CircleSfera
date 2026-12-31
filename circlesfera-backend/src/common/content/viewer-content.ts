import type { Prisma } from '@prisma/client';

type SettingsReader = Pick<
  Prisma.TransactionClient,
  'profile' | 'userSettings'
>;

/**
 * What a viewer asked to see of sensitive content: whether posts rated
 * mature are shown at all, and whether those shown are blurred until
 * pressed. Read from the settings of the person behind the Profile; a guest
 * sees no mature posts, blurred.
 */
export interface ViewerContent {
  allowMature: boolean;
  blurSensitiveContent: boolean;
}

const GUEST: ViewerContent = { allowMature: false, blurSensitiveContent: true };

const contentOf = (
  settings?: {
    contentPreference: string;
    blurSensitiveContent: boolean;
  } | null,
): ViewerContent => ({
  allowMature: settings?.contentPreference === 'MATURE',
  blurSensitiveContent: settings?.blurSensitiveContent ?? true,
});

export async function loadViewerContent(
  db: SettingsReader,
  profileId?: string | null,
): Promise<ViewerContent> {
  if (!profileId) return GUEST;
  // Settings belong to the person (User.id), not to the Profile.
  const profile = await db.profile.findUnique({
    where: { id: profileId },
    select: { userId: true },
  });
  if (!profile) return GUEST;
  const settings = await db.userSettings.findUnique({
    where: { userId: profile.userId },
    select: { contentPreference: true, blurSensitiveContent: true },
  });
  return contentOf(settings);
}

/** The same for several Profiles at once. One not found is a guest. */
export async function loadViewersContent(
  db: Pick<Prisma.TransactionClient, 'profile'>,
  profileIds: string[],
): Promise<(profileId: string) => ViewerContent> {
  const profiles = await db.profile.findMany({
    where: { id: { in: profileIds } },
    select: {
      id: true,
      user: {
        select: {
          settings: {
            select: { contentPreference: true, blurSensitiveContent: true },
          },
        },
      },
    },
  });
  const contents = new Map(
    profiles.map((p) => [p.id, contentOf(p.user?.settings)]),
  );
  return (profileId) => contents.get(profileId) ?? GUEST;
}

/** The posts a list may show: mature ones only to who allows them. */
export function matureWhere(content: ViewerContent): Prisma.PostWhereInput {
  return content.allowMature ? {} : { contentRating: 'GENERAL' };
}

/**
 * Whether a post shows blurred: rated mature, and the viewer blurs sensitive
 * content or does not allow it (a mature post reached directly, by its link).
 * An author never sees their own post blurred.
 */
export function shouldBlur(
  post: { contentRating?: string | null; profileId?: string },
  content: ViewerContent,
  viewerProfileId?: string | null,
): boolean {
  if (post.contentRating !== 'MATURE') return false;
  if (viewerProfileId && post.profileId === viewerProfileId) return false;
  return content.blurSensitiveContent || !content.allowMature;
}

/** The post, saying whether it shows blurred to this viewer. */
export function withBlur<
  T extends { contentRating?: string | null; profileId?: string },
>(
  post: T,
  content: ViewerContent,
  viewerProfileId?: string | null,
): T & { shouldBlurSensitive: boolean } {
  return {
    ...post,
    shouldBlurSensitive: shouldBlur(post, content, viewerProfileId),
  };
}
