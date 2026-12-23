import type { Page } from '@playwright/test';

type Kept = Window & { sentFiles: { blob: Blob; name: string }[] };

/**
 * Keeps, in the page, every file sent in a form: not every browser gives the
 * test one. To be asked for before the page opens.
 */
export async function keepSentFiles(page: Page) {
  await page.addInitScript(() => {
    const kept: Kept['sentFiles'] = [];
    (window as unknown as Kept).sentFiles = kept;
    const append = FormData.prototype.append as (
      this: FormData,
      ...args: [string, string | Blob, string?]
    ) => void;
    FormData.prototype.append = function (
      this: FormData,
      name: string,
      value: string | Blob,
      fileName?: string,
    ) {
      if (value instanceof Blob) {
        kept.push({ blob: value, name: fileName ?? (value as File).name });
      }
      if (fileName === undefined) append.call(this, name, value);
      else append.call(this, name, value, fileName);
    };
  });
}

/** How long each video sent lasts, as the browser reads it, in ms. */
export function sentVideoLengths(page: Page) {
  return page.evaluate(() =>
    Promise.all(
      (window as unknown as Kept).sentFiles
        .filter(({ blob }) => blob.type.startsWith('video/'))
        .map(
          ({ blob }) =>
            new Promise<number>((resolve, reject) => {
              const video = document.createElement('video');
              const read = () => {
                if (Number.isFinite(video.duration)) {
                  resolve(video.duration * 1000);
                } else if (video.currentTime === 0) {
                  video.currentTime = Number.MAX_SAFE_INTEGER;
                }
              };
              video.onloadedmetadata = read;
              video.ondurationchange = read;
              video.onerror = () => reject(new Error('unreadable video'));
              video.src = URL.createObjectURL(blob);
            }),
        ),
    ),
  );
}

/**
 * What is painted on a see-through picture, by its address or the last one
 * sent: how many pixels have anything, and how many are the half see-through
 * white of the mark around a selected piece.
 */
export function paintOf(page: Page, address?: string) {
  return page.evaluate(async (url) => {
    const { sentFiles } = window as unknown as Kept;
    const picture = url
      ? await (await fetch(url)).blob()
      : sentFiles.filter(({ blob }) => blob.type === 'image/png').at(-1)?.blob;
    if (!picture) throw new Error('No picture');
    const bitmap = await createImageBitmap(picture);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No 2D context');
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let painted = 0;
    let mark = 0;
    let red = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      if (a > 0) painted += 1;
      if (r > 240 && g > 240 && b > 240 && a > 100 && a < 180) mark += 1;
      if (r > 200 && g < 90 && b < 90 && a > 200) red += 1;
    }
    return { painted, mark, red };
  }, address);
}

/** A line of text: its middle and its ends, in px from the middle of the canvas. */
export interface TextLine {
  middle: number;
  left: number;
  right: number;
}

/** The lines the text inside an element shows in, as the browser lays it out. */
export function linesOf(page: Page, selector: string): Promise<TextLine[]> {
  return page.evaluate((inside) => {
    const root = document.querySelector(inside);
    const canvas = document.querySelector('[data-testid="story-canvas"]');
    if (!root || !canvas) throw new Error(`${inside} is not on the screen`);
    const box = canvas.getBoundingClientRect();
    const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
    const lines: TextLine[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? '';
      for (let i = 0; i < text.length; i++) {
        // A space at the end of a line is not seen.
        if (!text[i].trim()) continue;
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const at = range.getBoundingClientRect();
        const middle = at.top + at.height / 2 - y;
        const line = lines.find((l) => Math.abs(l.middle - middle) < 4);
        const [left, right] = [at.left - x, at.right - x];
        if (!line) lines.push({ middle, left, right });
        else {
          line.left = Math.min(line.left, left);
          line.right = Math.max(line.right, right);
        }
      }
    }
    return lines;
  }, selector);
}

/**
 * Where the white letters of the last picture sent begin and end, on the
 * lines whose middles are given, for a canvas of the given width.
 */
export function whiteLines(
  page: Page,
  middles: number[],
  canvasWidth: number,
): Promise<TextLine[]> {
  return page.evaluate(
    async ([rows, width]) => {
      const picture = (window as unknown as Kept).sentFiles
        .filter(({ blob }) => blob.type === 'image/png')
        .at(-1)?.blob;
      if (!picture) throw new Error('No picture');
      const bitmap = await createImageBitmap(picture);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('No 2D context');
      ctx.drawImage(bitmap, 0, 0);
      const scale = bitmap.width / width;
      return rows.map((middle) => {
        // The band the small letters fill, clear of the lines around it.
        const top = Math.round(bitmap.height / 2 + (middle - 4) * scale);
        const height = Math.round(9 * scale);
        const { data } = ctx.getImageData(0, top, bitmap.width, height);
        let left = Number.POSITIVE_INFINITY;
        let right = Number.NEGATIVE_INFINITY;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] < 225 || data[i + 1] < 225 || data[i + 2] < 225) continue;
          const x = ((i / 4) % bitmap.width) / scale - width / 2;
          left = Math.min(left, x);
          right = Math.max(right, x);
        }
        return { middle, left, right };
      });
    },
    [middles, canvasWidth] as const,
  );
}
