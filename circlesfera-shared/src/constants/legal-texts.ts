/**
 * The version of the Privacy Policy and the Terms of Service the app shows,
 * in the form YYYY-MM-DD, and the date the in-app notice of a change shows.
 * Both texts promise to tell people in the app when they change (Privacy
 * section 9, Terms section 11): a signed-in person whose last seen version
 * differs is shown the notice once, and a new account starts at this version.
 * It changes whenever either text changes.
 *
 * 2026-12-05: retention periods, who data is shared with (Apple, Slack,
 * GIPHY, VIES), the newsletter, identity verification, 18 or over to pay,
 * failed renewals and how promotions work.
 * 2026-12-27: teams on a Business profile (Terms section 2), approved on
 * 12 December 2026 and announced in the app 15 days before it is in force.
 * Privacy section 2 also names the data of a support request sent without an
 * account (approved on 13 December 2026); it changes nothing for account
 * holders, so it joins this version.
 */
export const LEGAL_TEXTS_VERSION = '2026-12-27';

/**
 * The day, in UTC, from which the texts of LEGAL_TEXTS_VERSION are in force.
 * Until then the app announces the change: the notice says the Terms change
 * on that day, and the Terms page shows the new text marked as announced.
 */
export const LEGAL_TEXTS_IN_FORCE_FROM: string = LEGAL_TEXTS_VERSION;

/**
 * The version in force before LEGAL_TEXTS_VERSION. While the current version
 * is only announced, a person who has not been told of this one is told of
 * both: what changed on this day, and what changes on the day above.
 */
export const LEGAL_TEXTS_PREVIOUS_VERSION = '2026-12-05';
