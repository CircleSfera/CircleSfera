import { afterEach, describe, expect, it, vi } from 'vitest';
import { readWrittenText } from './storyWrittenText';

/**
 * Lays the text out as a browser would, `perLine` letters of 10 px a line:
 * the test page has no layout of its own.
 */
function layOut(perLine: number) {
  const lineOf = (text: string, index: number) => {
    let line = 0;
    let used = 0;
    for (const [i, word] of text.split(/(?<=[ \n])/).entries()) {
      if (i > 0 && used + word.trimEnd().length > perLine) {
        line += 1;
        used = 0;
      }
      if (index < word.length) return line;
      index -= word.length;
      used += word.length;
      if (word.endsWith('\n')) {
        line += 1;
        used = 0;
      }
    }
    return line;
  };
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    width: perLine * 10,
  } as DOMRect);
  Range.prototype.getClientRects = function (this: Range) {
    const text = this.startContainer.textContent ?? '';
    const top = lineOf(text, this.startOffset) * 24;
    return [{ top, height: 24 }] as unknown as DOMRectList;
  };
}

function editor(connected = true) {
  const el = document.createElement('div');
  el.style.lineHeight = '24px';
  if (connected) document.body.append(el);
  return el;
}

describe('readWrittenText', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('reads each line as it broke, without the space it broke at', () => {
    layOut(16);
    expect(readWrittenText(editor(), 'Feliz cumpleaños Lucía')).toEqual({
      lines: ['Feliz cumpleaños', 'Lucía'],
      width: 160,
    });
  });

  it('reads the same lines and width when it is shown smaller', () => {
    layOut(16);
    const el = editor();
    // Twice as large as it shows, so its lines are half as far apart.
    el.style.width = '320px';
    el.style.lineHeight = '48px';
    expect(readWrittenText(el, 'Feliz cumpleaños Lucía')).toEqual({
      lines: ['Feliz cumpleaños', 'Lucía'],
      width: 320,
    });
  });

  it('keeps the breaks the person wrote, and empty lines', () => {
    layOut(20);
    expect(readWrittenText(editor(), 'Hola\n\nadiós a todos')?.lines).toEqual([
      'Hola',
      '',
      'adiós a todos',
    ]);
  });

  it('is nothing where there is no layout, and leaves the editor as it was', () => {
    const el = editor();
    el.textContent = 'sin tocar';
    expect(readWrittenText(el, 'Hola')).toBeUndefined();
    expect(el).toHaveTextContent('sin tocar');
    layOut(10);
    expect(readWrittenText(editor(false), 'Hola')).toBeUndefined();
    expect(readWrittenText(null, 'Hola')).toBeUndefined();
  });
});
