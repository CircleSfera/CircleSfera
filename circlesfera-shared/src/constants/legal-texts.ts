/**
 * The version of the Privacy Policy and the Terms of Service the app shows,
 * in the form YYYY-MM-DD, and the date the in-app notice of a change shows.
 * Both texts promise to tell people in the app when they change (Privacy
 * section 9, Terms section 11): a signed-in person whose last seen version
 * differs is shown the notice once, and a new account starts at the version
 * its app showed at sign-up. It changes whenever either text changes.
 *
 * LEGAL_TEXTS_PREVIOUS_VERSION: retention periods, who data is shared with
 * (Apple, Slack, GIPHY, VIES), the newsletter, identity verification, 18 or
 * older to pay, failed renewals and how promotions work.
 * This version: teams on a Business profile (Terms section 2), announced in
 * the app 15 days before it is in force. Privacy section 2 also names the
 * data of a support request sent without an account; it changes nothing for
 * account holders, so it joins this version. Privacy section 5 also says what
 * search engines and shared links show of a public profile and its posts; the
 * posts of creator and business profiles are listed for search engines from
 * the day this version is in force. And Privacy sections 2 and 3 say that
 * lives are recorded, what for and on what ground.
 */
export const LEGAL_TEXTS_VERSION = '2026-12-27';

/**
 * The day, in UTC, from which the texts of LEGAL_TEXTS_VERSION are in force.
 * Until then the app announces the change: the notice says the Terms change
 * on that day, and the Terms page shows the new text marked as announced.
 */
export const LEGAL_TEXTS_IN_FORCE_FROM: string = LEGAL_TEXTS_VERSION;

/**
 * The day, in UTC, from which the Privacy Policy lets search engines list the
 * public posts of Creator and Business Profiles (section 5). It is fixed:
 * a later version of the legal texts, announced before it is in force, does
 * not stop the listing nor mark that paragraph as announced again. A later
 * version that changes the words of that paragraph needs its own
 * announcement of them: the Privacy page shows the paragraph as in force from
 * this day.
 */
export const POSTS_IN_SEARCH_ENGINES_IN_FORCE_FROM = '2026-12-27';

/**
 * The day, in UTC, from which the Privacy Policy says that the topic of each
 * post is kept, to choose ads. Until then no post is given one. It is fixed,
 * like the one above.
 */
export const POST_TOPICS_IN_FORCE_FROM = '2027-01-20';

/**
 * The version in force before LEGAL_TEXTS_VERSION. While the current version
 * is only announced, a person who has not been told of this one is told of
 * both: what changed on this day, and what changes on the day above.
 */
export const LEGAL_TEXTS_PREVIOUS_VERSION = '2026-12-05';

/**
 * What a person who has seen the notice of LEGAL_TEXTS_VERSION has recorded
 * (legalNoticeSeenVersion), and what the app compares it with. It is the
 * version itself, followed by '#' and a revision when the texts of a version
 * still only announced changed after its notice was first shown, so everyone
 * is told once more.
 *
 * Revision 2: the Privacy Policy (section 5) joined the announced version
 * after its notice had said only that the Terms change, so everyone is told
 * again.
 * Revision 3: the recording of lives joined it (Privacy sections 2 and 3).
 */
export const LEGAL_NOTICE_SEEN = `${LEGAL_TEXTS_VERSION}#3`;

/**
 * The notice of the version that comes after this one, known before any app
 * shows it. Going back to this version from the next one then still takes what
 * an app already open says, and never tells again who was told of the later
 * texts.
 */
const LEGAL_NOTICE_NEXT = '2027-01-20';

/**
 * Every notice an app says it showed, the oldest first. An app not updated
 * after the texts change names the notice it was built with, and that one is
 * what is recorded. When LEGAL_NOTICE_SEEN changes, its former value stays
 * here before it. After it come only those not shown yet.
 */
export const LEGAL_NOTICES: readonly string[] = [
  `${LEGAL_TEXTS_VERSION}#2`,
  LEGAL_NOTICE_SEEN,
  LEGAL_NOTICE_NEXT,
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
