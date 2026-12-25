import type { Prisma } from '@prisma/client';

// How a promotion is aimed: by country, from the closed list, and by the
// language people use the app in.

/**
 * The country of a viewer: the one the person chose in settings, or else the
 * one of the network at sign-up. Never the free text of a location. Of
 * someone who objects to ads chosen by context, none: only what is aimed
 * everywhere reaches them.
 */
export function adCountryOf(
  user:
    | (Parameters<typeof viewerCountryOf>[0] & {
        adContextObjection?: object | null;
      })
    | null
    | undefined,
): string | null {
  return user?.adContextObjection ? null : viewerCountryOf(user);
}

/**
 * The country of a person: the one they chose in settings, or else the one of
 * the network at sign-up. Never the free text of a location.
 */
export function viewerCountryOf(
  user:
    | {
        signupCountry?: string | null;
        settings?: { country?: string | null } | null;
      }
    | null
    | undefined,
): string | null {
  return user?.settings?.country ?? user?.signupCountry ?? null;
}

/**
 * Whether a promotion reaches a viewer: one with languages, only who uses the
 * app in one of them; one with countries, only a viewer known to be in one of
 * them. With none, everybody.
 */
export function promotionReaches(
  promotion: { countries: string | null; languages: string[] },
  viewer: { country: string | null; language: string },
): boolean {
  const { languages } = promotion;
  if (languages.length > 0 && !languages.includes(viewer.language)) {
    return false;
  }
  const countries = (promotion.countries ?? '').split(',').filter(Boolean);
  if (countries.length === 0) return true;
  return !!viewer.country && countries.includes(viewer.country);
}

/**
 * Whether what is paid for is aimed at a person now. It is asked before a view
 * is charged: whom it is aimed at, or the language they use, may have changed
 * since it was given to them, or they may object now to ads chosen by context,
 * as those with topics are.
 */
export async function stillReaches(
  db: Pick<Prisma.TransactionClient, 'user'>,
  userId: string,
  aimed: { countries: string[]; languages: string[]; topics?: string[] },
): Promise<boolean> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      locale: true,
      signupCountry: true,
      settings: { select: { country: true } },
      adContextObjection: { select: { userId: true } },
    },
  });
  if (!user) return false;
  if (user.adContextObjection && aimed.topics?.length) return false;
  return promotionReaches(
    { countries: aimed.countries.join(','), languages: aimed.languages },
    { country: adCountryOf(user), language: user.locale },
  );
}
