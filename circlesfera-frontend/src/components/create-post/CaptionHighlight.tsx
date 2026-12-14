import { forwardRef, type ReactNode } from 'react';
import { splitTagged } from '../../utils/mentions';

// A hashtag: # at the start or after a space, then its word. Mentions follow
// the shared rule (findMentions, circlesfera-shared), the one the server reads.
const HASHTAG = /(?:^|\s)(#[\p{L}\p{N}_.]+)/gu;

/** The caption with its mentions and hashtags marked, for the copy below. */
export function markCaption(text: string): ReactNode[] {
  return splitTagged(text, HASHTAG).map((piece) =>
    piece.kind === 'text' ? (
      piece.text
    ) : (
      <span key={piece.start} className="text-brand-blue">
        {piece.text}
      </span>
    ),
  );
}

/**
 * A copy of the caption laid exactly under its field, as Instagram shows a
 * caption being written: the text in the field is clear and this copy shows
 * through it, with each @mention and #hashtag in blue. It takes the field's
 * own text classes so every line falls in the same place.
 */
export const CaptionHighlight = forwardRef<
  HTMLDivElement,
  { text: string; className: string }
>(function CaptionHighlight({ text, className }, ref) {
  return (
    <div
      ref={ref}
      aria-hidden
      className={`pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap wrap-break-word ${className}`}
    >
      {markCaption(text)}
      {/* A last empty line still takes its height, as in the field. */}
      {'​'}
    </div>
  );
});
