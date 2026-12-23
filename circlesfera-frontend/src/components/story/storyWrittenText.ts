/** A text as it was written: its lines, and the width it took, in px. */
export interface WrittenText {
  lines: string[];
  width: number;
}

/** Where each character of a text node is, from the top of the page. */
function middles(text: Text): (number | null)[] {
  const range = document.createRange();
  return Array.from({ length: text.length }, (_, i) => {
    range.setStart(text, i);
    range.setEnd(text, i + 1);
    const box = Array.from(range.getClientRects()).at(-1);
    return box ? box.top + box.height / 2 : null;
  });
}

/**
 * The lines of a text as the editor shows it, read before the editor closes.
 * The story keeps them: laid out again somewhere else, by another width or by
 * the picture's own measures, the same words would break in other places.
 * Nothing where the page has no layout to read.
 */
export function readWrittenText(
  editor: HTMLElement | null,
  content: string,
): WrittenText | undefined {
  if (!editor?.isConnected || editor.getBoundingClientRect().width === 0) {
    return undefined;
  }
  // As it is kept, in one piece: without the spaces around it.
  editor.textContent = content;
  const text = editor.firstChild;
  if (!(text instanceof Text)) return undefined;
  // The editor may be shown smaller than it is, with the canvas: what is
  // measured on the screen is taken to its own size.
  const style = getComputedStyle(editor);
  const shownWidth = editor.getBoundingClientRect().width;
  const width = Number.parseFloat(style.width) || shownWidth;
  const lineHeight = Number.parseFloat(style.lineHeight) * (shownWidth / width);
  const at = middles(text);
  const lines = [''];
  let line: number | null = null;
  for (let i = 0; i < content.length; i++) {
    const char = content[i];
    if (char === '\n') {
      lines.push('');
      line = null;
      continue;
    }
    const middle = at[i];
    if (middle !== null) {
      if (line !== null && middle - line > lineHeight / 2) {
        // The space a line breaks at takes no room at its end.
        lines[lines.length - 1] = (lines.at(-1) ?? '').trimEnd();
        lines.push('');
      }
      line = middle;
    }
    lines[lines.length - 1] += char;
  }
  return { lines, width };
}
