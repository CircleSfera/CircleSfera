import { LEGAL_TEXTS_IN_FORCE_FROM } from '@circlesfera/shared';
import { AccountType } from '@prisma/client';

// Who search engines may show, by age and by the kind of Profile (PD-095).
// Only Prisma's enums and shared constants here, so that any module can use the rule (the
// settings read it as the site map and the post pages do, see
// indexablePostsSql in seo.service.ts).

// The youngest a person may be for a link to their Profile or post to show
// their content in its preview card (PD-095): a minor's content shows the
// plain CircleSfera card. An account without a date of birth is not known to
// be 18 or older, and shows the plain card too, as the ads rule reads it
// (PD-094).
//
// Wording: the code and its documents say "18 or older" (or "of age"),
// never "adult", which reads as adult content.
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
 * A date of birth before this one is that of someone 18 or older on `now`:
 * midnight after the latest such date of birth, so that the whole of that day
 * counts (dates of birth written before they were kept as a day carry a time).
 */
export function ofAgeBornBefore(now: Date): Date {
  const latest = latestBirthDateOfAge(LINK_PREVIEW_MIN_AGE, now);
  return new Date(
    Date.UTC(
      latest.getUTCFullYear(),
      latest.getUTCMonth(),
      latest.getUTCDate() + 1,
    ),
  );
}

// The Privacy Policy says search engines may show the public posts of
// Creator and Business Profiles from the version in force on
// LEGAL_TEXTS_IN_FORCE_FROM (a UTC day; PD-095, owner's decision of 15
// December 2026). Before midnight UTC of that day no post is listed.
export const POSTS_IN_SEARCH_ENGINES_FROM = new Date(
  `${LEGAL_TEXTS_IN_FORCE_FROM}T00:00:00.000Z`,
);

/** Whether posts may be listed for search engines on `now` at all. */
export function postsInSearchEnginesInForce(now: Date): boolean {
  return now.getTime() >= POSTS_IN_SEARCH_ENGINES_FROM.getTime();
}

// The kinds of Profile whose public posts search engines may list, while
// the Profile allows it (PD-095, amended, as Instagram since 10 July 2025):
// a Personal Profile's posts never are.
export const SEARCH_ENGINE_POST_ACCOUNT_TYPES: readonly AccountType[] = [
  AccountType.CREATOR,
  AccountType.BUSINESS,
];

/**
 * Whether a Profile has the setting at all: a Creator or Business Profile of
 * someone 18 or older by their date of birth. Any other Profile is not
 * offered it, and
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
    dateOfBirth < ofAgeBornBefore(now)
  );
}
