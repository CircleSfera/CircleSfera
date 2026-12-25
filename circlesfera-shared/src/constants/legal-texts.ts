/**
 * The version of the Privacy Policy, the Terms of Service and the Community
 * Guidelines the app shows, in the form YYYY-MM-DD, and the date the in-app
 * notice of a change shows.
 * Both texts promise to tell people in the app when they change (Privacy
 * section 9, Terms section 11): a signed-in person whose last seen version
 * differs is shown the notice once, and a new account starts at the version
 * its app showed at sign-up. It changes whenever any of the texts changes.
 *
 * LEGAL_TEXTS_PREVIOUS_VERSION: teams on a Business profile (Terms section
 * 2), what search engines and shared links show of a public profile and its
 * posts (Privacy section 5), and that lives are recorded (Privacy sections 2
 * and 3).
 * This version: ads. What is kept to choose them, on what ground, for how
 * long and how to object (Privacy), and who may buy them and under which
 * terms (Terms and Community Guidelines). Announced in the app at least 15
 * days before it is in force.
 */
export const LEGAL_TEXTS_VERSION = '2027-01-20';

/**
 * The day, in UTC, from which the texts of LEGAL_TEXTS_VERSION are in force.
 * Until then the app announces the change: the notice says the texts change
 * on that day, and their pages show what changes marked as announced.
 */
export const LEGAL_TEXTS_IN_FORCE_FROM: string = LEGAL_TEXTS_VERSION;

/**
 * The day, in UTC, from which the Privacy Policy lets search engines list the
 * public posts of Creator and Business Profiles (section 5). It is fixed:
 * a later version of the legal texts, announced before it is in force, does
 * not stop the listing.
 */
export const POSTS_IN_SEARCH_ENGINES_IN_FORCE_FROM = '2026-12-27';

/**
 * The day, in UTC, from which the Privacy Policy says that the topic of each
 * post is kept, to choose ads. Until then no post is given one. It is fixed,
 * like the one above.
 */
export const POST_TOPICS_IN_FORCE_FROM = '2027-01-20';

/**
 * The day, in UTC, from which the Privacy Policy says that the proof of what a
 * deleted account chose about its ads is kept. Until then nothing is kept of
 * an objection to ads. It is fixed, like the one above.
 */
export const AD_OBJECTION_PROOF_IN_FORCE_FROM = '2027-01-20';

/**
 * The version in force before LEGAL_TEXTS_VERSION. While the current version
 * is only announced, a person who has not been told of this one is told of
 * both: what changed on this day, and what changes on the day above.
 */
export const LEGAL_TEXTS_PREVIOUS_VERSION = '2026-12-27';

/** What a person told of the whole of that version has recorded. */
export const LEGAL_NOTICE_PREVIOUS = `${LEGAL_TEXTS_PREVIOUS_VERSION}#3`;

/**
 * What a person who has seen the notice of LEGAL_TEXTS_VERSION has recorded
 * (legalNoticeSeenVersion), and what the app compares it with. It is the
 * version itself, followed by '#' and a revision when the texts of a version
 * still only announced changed after its notice was first shown, so everyone
 * is told once more.
 */
export const LEGAL_NOTICE_SEEN: string = LEGAL_TEXTS_VERSION;

/**
 * Every notice an app says it showed, the oldest first and LEGAL_NOTICE_SEEN
 * last. An app not updated after the texts change names the notice it was
 * built with, and that one is what is recorded. When LEGAL_NOTICE_SEEN
 * changes, its former value stays here before it. The notice of a version to
 * come is added after it one deploy earlier, so going back refuses nothing.
 */
export const LEGAL_NOTICES: readonly string[] = [
  `${LEGAL_TEXTS_PREVIOUS_VERSION}#2`,
  LEGAL_NOTICE_PREVIOUS,
  LEGAL_NOTICE_SEEN,
];

/**
 * Whether `recorded`, a recorded legalNoticeSeenVersion, is the notice this
 * app shows, one that comes after it, or one of a later version, whatever its
 * revision and even if this app does not know it: there is nothing left to
 * tell that person here.
 */
export function toldOfCurrentNotice(
  recorded: string | null | undefined,
): boolean {
  if (!recorded) return false;
  return (
    LEGAL_NOTICES.indexOf(recorded) >=
      LEGAL_NOTICES.indexOf(LEGAL_NOTICE_SEEN) ||
    recorded.split('#')[0] > LEGAL_TEXTS_VERSION
  );
}

/**
 * Whether `seen`, a recorded legalNoticeSeenVersion, is the notice of the
 * current version in an earlier revision: that person was already told what
 * changes on LEGAL_TEXTS_IN_FORCE_FROM, in its earlier words.
 */
export function seenEarlierNoticeOfVersion(
  seen: string | null | undefined,
): boolean {
  return (
    (seen === LEGAL_TEXTS_VERSION ||
      !!seen?.startsWith(`${LEGAL_TEXTS_VERSION}#`)) &&
    seen !== LEGAL_NOTICE_SEEN
  );
}
