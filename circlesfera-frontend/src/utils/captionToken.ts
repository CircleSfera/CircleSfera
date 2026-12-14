import { MENTION_DRAFT_PATTERN } from '@circlesfera/shared';

/**
 * How much has to be typed before suggestions show, as on Instagram: people
 * right after @ (those followed), tags from the first letter after #.
 */
export const SUGGEST_MIN_CHARS = { mention: 0, hashtag: 1 } as const;

/** A mention or a hashtag being written, and where it starts. */
export interface CaptionToken {
  kind: 'mention' | 'hashtag';
  query: string;
  start: number;
}

// A hashtag being written: the word right before the cursor, when it starts
// with # after a space or at the start of the text. A mention being written
// follows the shared rule (MENTION_DRAFT_PATTERN, circlesfera-shared), so
// "(@an" is one and "@josé" is not.
const HASHTAG_TOKEN = /(?:^|\s)#([\p{L}\p{N}_.]*)$/u;

/** The mention or hashtag being written where the cursor is, if any. */
export function tokenAt(text: string, cursor: number): CaptionToken | null {
  const before = text.slice(0, cursor);
  const mention = MENTION_DRAFT_PATTERN.exec(before);
  const hashtag = mention ? null : HASHTAG_TOKEN.exec(before);
  const query = mention?.[1] ?? hashtag?.[1];
  if (query === undefined) return null;
  return {
    kind: mention ? 'mention' : 'hashtag',
    query,
    start: cursor - query.length - 1,
  };
}

/**
 * The text with the word being written replaced by the one chosen, and a
 * space after it; with where the cursor goes next.
 */
export function completeToken(
  text: string,
  token: CaptionToken,
  cursor: number,
  value: string,
): { text: string; cursor: number } {
  const sign = token.kind === 'mention' ? '@' : '#';
  const inserted = `${sign}${value} `;
  const after = text.slice(cursor).replace(/^\S*/u, '').replace(/^ /, '');
  return {
    text: text.slice(0, token.start) + inserted + after,
    cursor: token.start + inserted.length,
  };
}
