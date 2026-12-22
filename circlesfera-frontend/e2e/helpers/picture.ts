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
