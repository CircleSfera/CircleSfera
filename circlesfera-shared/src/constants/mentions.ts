/**
 * Mentions in text people write (captions, comments), as Instagram and
 * twitter-text read them. One rule for the web app and the server: what is
 * linked is who is told.
 *
 * - An @ starts a mention at the start of the text, or after a character
 *   that is not a letter, a digit, "_", ".", "/", nor one of !#$%&*@ (PD-111,
 *   as twitter-text): "ana@gmail.com", "ana@@gmail.com" and
 *   "youtube.com/@ana" mention nobody, "(@ana)" mentions ana.
 * - An @ inside a web address (from http://, https:// or www. to the next
 *   space) is no mention.
 * - The name is the run of [A-Za-z0-9._] after the @, without the dots at
 *   its end, which close a sentence: "@ana." names ana, "@john.doe" names
 *   john.doe.
 * - A run followed at once by a letter no username has, or by another @, is
 *   no mention at all: "@josé" mentions nobody.
 * - A name longer than a username may be is no mention.
 */

import { USERNAME_MAX_LENGTH } from './usernames.js';

/** The longest a username is, and so the longest name a mention has. */
export const MENTION_NAME_MAX_LENGTH = USERNAME_MAX_LENGTH;

/**
 * An @ where a mention may start, and the whole run of username characters
 * after it, not followed by a letter or an @. Group 1 is what comes before
 * the @ (nothing, or one character), group 2 the run, dots at its end
 * included: findMentions makes the name of it.
 */
export const MENTION_PATTERN =
  /(^|[^\p{L}\p{N}_./!#$%&*@＠])@([A-Za-z0-9._]+)(?![\p{L}\p{N}_.@＠])/gu;

/**
 * A mention still being written at the end of the text: the @ where a
 * mention may start and what follows it so far (group 1, maybe empty).
 */
export const MENTION_DRAFT_PATTERN =
  /(?:^|[^\p{L}\p{N}_./!#$%&*@＠])@([A-Za-z0-9._]*)$/u;

/** A web address, from its scheme or "www." to the next space. */
const WEB_ADDRESS_PATTERN = /(?:https?:\/\/|\bwww\.)\S+/giu;

/** A mention found in a text: the name, and where "@name" starts and ends. */
export interface MentionMatch {
  name: string;
  /** Index of the @. */
  start: number;
  /** Index right after the name. */
  end: number;
}

// The run without the dots at its end. A loop, not /\.+$/: on a long run
// of dots that does not end the text, that pattern tries again from every
// dot, and a text of many dots would take time growing with its square.
function withoutEndDots(run: string): string {
  let end = run.length;
  while (end > 0 && run[end - 1] === '.') end--;
  return run.slice(0, end);
}

/** Each mention of the text, in order, with where it is. */
export function findMentions(text: string | null | undefined): MentionMatch[] {
  if (!text) return [];
  const addresses = [...text.matchAll(WEB_ADDRESS_PATTERN)].map((m) => ({
    from: m.index ?? 0,
    to: (m.index ?? 0) + m[0].length,
  }));
  const found: MentionMatch[] = [];
  // A copy, so a lastIndex left on the shared pattern changes nothing.
  for (const match of text.matchAll(new RegExp(MENTION_PATTERN))) {
    const name = withoutEndDots(match[2]);
    if (!name || name.length > MENTION_NAME_MAX_LENGTH) continue;
    const start = (match.index ?? 0) + match[1].length;
    if (addresses.some((a) => start >= a.from && start < a.to)) continue;
    found.push({ name, start, end: start + 1 + name.length });
  }
  return found;
}

/**
 * How many people a caption tells: its first 20 names. The text is kept
 * whole; a name past them is neither looked up nor told.
 */
export const MENTION_LIMIT_CAPTION = 20;

/** How many people a comment tells: its first 5 names, as Instagram. */
export const MENTION_LIMIT_COMMENT = 5;

/**
 * The names the text mentions, without the "@", in order, once each
 * whatever its case (a username is one name in any case: "@Ana" and "@ana"
 * are one, written as it first appears). With `limit`, only the first
 * `limit` of them.
 */
export function extractMentionNames(
  text: string | null | undefined,
  limit = Number.POSITIVE_INFINITY,
): string[] {
  const names = new Map<string, string>();
  for (const { name } of findMentions(text)) {
    if (names.size >= limit) break;
    const key = name.toLowerCase();
    if (!names.has(key)) names.set(key, name);
  }
  return [...names.values()];
}
