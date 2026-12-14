/**
 * Mentions in text people write (captions, comments), as Instagram and
 * twitter-text read them. One rule for the web app and the server: what is
 * linked is who is told.
 *
 * - An @ starts a mention at the start of the text, or after a character
 *   that is not a letter, a digit, "_" or "." (so "ana@gmail.com" mentions
 *   nobody, and "(@ana)" mentions ana).
 * - The name is the run of [A-Za-z0-9._] after the @, without the dots at
 *   its end, which close a sentence: "@ana." names ana, "@john.doe" names
 *   john.doe.
 * - A letter no username has ends the name: "@josé" names jos.
 * - A name longer than a username may be is no mention.
 */

/** The longest a username is, and so the longest name a mention has. */
export const MENTION_NAME_MAX_LENGTH = 30;

/**
 * An @ where a mention may start, and the run of username characters after
 * it. Group 1 is what comes before the @ (nothing, or one character), group 2
 * the run, dots at its end included: findMentions makes the name of it.
 */
export const MENTION_PATTERN = /(^|[^\p{L}\p{N}_.])@([A-Za-z0-9._]+)/gu;

/**
 * A mention still being written at the end of the text: the @ where a
 * mention may start and what follows it so far (group 1, maybe empty).
 */
export const MENTION_DRAFT_PATTERN = /(?:^|[^\p{L}\p{N}_.])@([A-Za-z0-9._]*)$/u;

/** A mention found in a text: the name, and where "@name" starts and ends. */
export interface MentionMatch {
  name: string;
  /** Index of the @. */
  start: number;
  /** Index right after the name. */
  end: number;
}

/** Each mention of the text, in order, with where it is. */
export function findMentions(text: string | null | undefined): MentionMatch[] {
  if (!text) return [];
  const found: MentionMatch[] = [];
  // A copy, so a lastIndex left on the shared pattern changes nothing.
  for (const match of text.matchAll(new RegExp(MENTION_PATTERN))) {
    const name = match[2].replace(/\.+$/, '');
    if (!name || name.length > MENTION_NAME_MAX_LENGTH) continue;
    const start = (match.index ?? 0) + match[1].length;
    found.push({ name, start, end: start + 1 + name.length });
  }
  return found;
}

/** The names the text mentions, once each, in order, without the "@". */
export function extractMentionNames(text: string | null | undefined): string[] {
  return [...new Set(findMentions(text).map((m) => m.name))];
}
