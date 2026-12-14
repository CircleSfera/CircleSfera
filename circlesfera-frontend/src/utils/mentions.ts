import { findMentions } from '@circlesfera/shared';

/** A piece of a text: plain, a mention (its name) or a hashtag. */
export type TaggedPiece =
  | { kind: 'text'; text: string; start: number }
  | { kind: 'mention'; text: string; start: number; name: string }
  | { kind: 'hashtag'; text: string; start: number };

/**
 * The text in pieces: its mentions, as the shared rule reads them
 * (findMentions, circlesfera-shared), its hashtags, and the plain text
 * between. `hashtag` is a global pattern whose last group is the hashtag;
 * what it takes before that group is plain text. A mention has no "#" and a
 * hashtag no "@", so the two never overlap.
 */
export function splitTagged(text: string, hashtag: RegExp): TaggedPiece[] {
  const found: TaggedPiece[] = findMentions(text).map((m) => ({
    kind: 'mention' as const,
    text: text.slice(m.start, m.end),
    start: m.start,
    name: m.name,
  }));
  for (const match of text.matchAll(hashtag)) {
    const tag = match[match.length - 1];
    if (!tag) continue;
    found.push({
      kind: 'hashtag',
      text: tag,
      start: (match.index ?? 0) + match[0].length - tag.length,
    });
  }
  found.sort((a, b) => a.start - b.start);

  const pieces: TaggedPiece[] = [];
  let last = 0;
  for (const piece of found) {
    if (piece.start > last) {
      pieces.push({
        kind: 'text',
        text: text.slice(last, piece.start),
        start: last,
      });
    }
    pieces.push(piece);
    last = piece.start + piece.text.length;
  }
  if (last < text.length) {
    pieces.push({ kind: 'text', text: text.slice(last), start: last });
  }
  return pieces;
}
