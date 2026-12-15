import { AccountType, type Prisma } from '@prisma/client';

// Who search engines may show, by age and by the kind of Profile (PD-095).
// Only Prisma's types and enums here, so that any module can use the rule
// (the settings read it as the site map and the post pages do).

// The youngest a person may be for a link to their Profile or post to show
// their content in its preview card (PD-095): a minor's content shows the
// plain CircleSfera card. An account without a date of birth is not known to
// be an adult, and shows the plain card too, as the ads rule reads it (PD-094).
export const LINK_PREVIEW_MIN_AGE = 18;

/**
 * The latest date of birth of someone `minAge` or older on `day`, as
 * `ageOn` counts (calendar dates at midnight UTC). On a day that the year of
 * birth does not have (29 February), the last day of that month.
 */
export function latestBirthDateOfAge(minAge: number, day: Date): Date {
  const year = day.getUTCFullYear() - minAge;
  const month = day.getUTCMonth();
  const date = new Date(Date.UTC(year, month, day.getUTCDate()));
  return date.getUTCMonth() === month
    ? date
    : new Date(Date.UTC(year, month + 1, 0));
}

/**
 * A date of birth before this one is an adult's on `now`: midnight after the
 * latest date of birth of an adult, so that the whole of that day counts
 * (dates of birth written before they were kept as a day carry a time).
 */
export function adultBornBefore(now: Date): Date {
  const latest = latestBirthDateOfAge(LINK_PREVIEW_MIN_AGE, now);
  return new Date(
    Date.UTC(
      latest.getUTCFullYear(),
      latest.getUTCMonth(),
      latest.getUTCDate() + 1,
    ),
  );
}

// The kinds of Profile whose public posts search engines may list, while
// the Profile allows it (PD-095, amended, as Instagram since 10 July 2025):
// a Personal Profile's posts never are.
export const SEARCH_ENGINE_POST_ACCOUNT_TYPES: readonly AccountType[] = [
  AccountType.CREATOR,
  AccountType.BUSINESS,
];

// What a Profile adds to the preview rule for its posts to be listed: the
// kind of Profile and its own choice. The site map reads it in the
// database, a post's page in memory (listsPostsInSearchEngines); both from
// the list above.
export const SEARCH_ENGINE_POSTS_PROFILE_WHERE = {
  accountType: { in: [...SEARCH_ENGINE_POST_ACCOUNT_TYPES] },
  postsInSearchEngines: true,
} satisfies Prisma.ProfileWhereInput;

/**
 * Whether the Profile's own part of the rule lets search engines list its
 * posts, for a Profile the preview rule already admits.
 */
export function listsPostsInSearchEngines(profile: {
  accountType: AccountType;
  postsInSearchEngines: boolean;
}): boolean {
  return (
    SEARCH_ENGINE_POST_ACCOUNT_TYPES.includes(profile.accountType) &&
    profile.postsInSearchEngines
  );
}

/**
 * Whether a Profile has the setting at all: a Creator or Business Profile of
 * an adult with a date of birth. Any other Profile is not offered it, and
 * its posts are never listed.
 */
export function offersPostsInSearchEngines(
  accountType: AccountType,
  dateOfBirth: Date | null | undefined,
  now: Date = new Date(),
): boolean {
  return (
    SEARCH_ENGINE_POST_ACCOUNT_TYPES.includes(accountType) &&
    !!dateOfBirth &&
    dateOfBirth < adultBornBefore(now)
  );
}
