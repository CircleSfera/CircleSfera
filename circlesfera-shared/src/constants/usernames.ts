/**
 * The shape of a username, as Instagram has it. One rule for the web app and
 * the server.
 *
 * - Every username is 3 to 30 letters (A-Z, a-z), digits, "." and "_".
 * - A new name, at sign-up or when a Profile is created or renamed, also may
 *   not start or end with a dot, nor hold two dots in a row: "an.a" may be
 *   taken, ".ana", "ana." and "an..a" may not.
 *
 * A Profile that already has a name breaking the second rule keeps it: it is
 * refused only when its name changes, as reserved names are.
 */

/** The shortest a username is. */
export const USERNAME_MIN_LENGTH = 3;

/** The longest a username is. */
export const USERNAME_MAX_LENGTH = 30;

/** What every username, an old one included, is made of. */
export const USERNAME_CHARACTERS_PATTERN = /^[a-zA-Z0-9._]+$/;

/**
 * A new username, without its length: runs of letters, digits and "_",
 * one dot between two of them. Unanchored, for an input's `pattern`
 * attribute, which anchors it itself.
 */
export const NEW_USERNAME_PATTERN_SOURCE = '[a-zA-Z0-9_]+(?:\\.[a-zA-Z0-9_]+)*';

/** A new username, without its length. */
export const NEW_USERNAME_PATTERN = new RegExp(
  `^${NEW_USERNAME_PATTERN_SOURCE}$`,
);

/**
 * What a refused new username is told, in English: the server's text. The
 * web app says the same (settings.profiles.form.username_invalid).
 */
export const NEW_USERNAME_RULE_MESSAGE =
  'Use 3-30 letters, numbers, dots or underscores, with no dot at the start or end and no two dots in a row';

/** Whether `username` may be taken as a new name. */
export function isValidNewUsername(username: string): boolean {
  return (
    username.length >= USERNAME_MIN_LENGTH &&
    username.length <= USERNAME_MAX_LENGTH &&
    NEW_USERNAME_PATTERN.test(username)
  );
}
