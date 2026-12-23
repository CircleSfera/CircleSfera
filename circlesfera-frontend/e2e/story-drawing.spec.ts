import { expect, type Page, test } from '@playwright/test';
import {
  editPreviewFrame,
  FIXTURES,
  openComposer,
  prepareComposerSession,
  uploadFixture,
  waitEditPreviewReady,
} from './helpers/composer';

/**
 * Drawing on a story, in a real browser on a phone (390×844), with the real
 * drawing canvas: each brush leaves its own mark, the eraser rubs out what it
 * passes over and nothing else, undo brings it back, and the drawing keeps its
 * place whatever size the canvas has.
 *
 * Every place is in the measure of a canvas 390 px wide, as it is on this
 * phone with no panel open: a panel, or another screen, shows it smaller.
 */
test.use({ viewport: { width: 390, height: 844 } });

const CANVAS_WIDTH = 390;

/** The colour of the drawing at a point of the canvas. */
async function pixel(page: Page, x: number, y: number) {
  return page.evaluate(
    ([px, py, width]) => {
      const canvas = document.querySelector<HTMLCanvasElement>(
        '[data-testid="story-drawing"] canvas.lower-canvas',
      );
      if (!canvas) throw new Error('no drawing canvas');
      const scale = canvas.width / width;
      const [r, g, b, a] = canvas
        .getContext('2d')
        ?.getImageData(Math.round(px * scale), Math.round(py * scale), 1, 1)
        .data ?? [0, 0, 0, 0];
      return { r, g, b, a };
    },
    [x, y, CANVAS_WIDTH],
  );
}

/** Moves a finger across the canvas from a point to another. */
async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  steps: number,
) {
  // Where the canvas is now: it moves and shrinks with the panel under it.
  const box = await page.getByTestId('story-drawing').boundingBox();
  if (!box) throw new Error('no drawing area');
  const at = (point: { x: number; y: number }) =>
    [
      box.x + (point.x * box.width) / CANVAS_WIDTH,
      box.y + (point.y * box.width) / CANVAS_WIDTH,
    ] as const;
  await page.mouse.move(...at(from));
  await page.mouse.down();
  await page.mouse.move(...at(to), { steps });
  await page.mouse.up();
}

/** A straight stroke across the canvas at a height, as a finger draws it. */
async function stroke(page: Page, y: number) {
  await drag(page, { x: 60, y }, { x: 260, y }, 12);
  return { x: 160, y };
}

/** Chooses the eraser, which hides the colours: the panel is shorter. */
async function chooseEraser(page: Page) {
  await page.getByRole('button', { name: 'Goma' }).click();
  await expect(page.getByText('Color', { exact: true })).toHaveCount(0);
}

/** Waits until the drawing at a point, as rendered, meets a condition. */
async function until(
  page: Page,
  at: { x: number; y: number },
  check: (px: { r: number; g: number; b: number; a: number }) => boolean,
) {
  await expect
    .poll(async () => check(await pixel(page, at.x, at.y)))
    .toBe(true);
}

/** Opens a text story and its drawing tools. */
async function openDrawing(page: Page) {
  await prepareComposerSession(page);
  await page.goto('/create?mode=story');
  await page
    .getByRole('button', { name: 'Crear Historia de Texto' })
    .first()
    .click();
  await page.getByRole('button', { name: 'Dibujar', exact: true }).click();
  await expect(page.getByText('Color', { exact: true })).toBeVisible();
}

test('each brush leaves its mark, the eraser rubs out what it passes over, and undo brings it back', async ({
  page,
}) => {
  await openDrawing(page);

  await page.getByRole('button', { name: 'Rojo' }).click();
  const pen = await stroke(page, 120);
  await until(page, pen, (px) => px.a === 255);
  const red = await pixel(page, pen.x, pen.y);
  expect(red.r).toBeGreaterThan(200);
  expect(red.g).toBeLessThan(90);
  expect(red.a).toBe(255);

  await page.getByRole('button', { name: 'Rotulador' }).click();
  const marker = await stroke(page, 220);
  await until(page, marker, (px) => px.a > 0);
  const half = await pixel(page, marker.x, marker.y);
  expect(half.a).toBeGreaterThan(90);
  expect(half.a).toBeLessThan(170);

  await page.getByRole('button', { name: 'Neón' }).click();
  await page.getByRole('button', { name: 'Verde' }).click();
  const neon = await stroke(page, 320);
  await until(page, neon, (px) => px.a > 0);
  const core = await pixel(page, neon.x, neon.y);
  expect(core.r).toBeGreaterThan(200);
  expect(core.b).toBeGreaterThan(200);
  // The glow, just outside the stroke, is green.
  const glow = await pixel(page, neon.x, neon.y + 7);
  expect(glow.g).toBeGreaterThan(glow.r);
  expect(glow.a).toBeGreaterThan(0);

  await chooseEraser(page);
  // Across the middle of the pen's stroke only.
  await drag(page, { x: pen.x, y: 100 }, { x: pen.x, y: 140 }, 8);
  await until(page, pen, (px) => px.a === 0);
  // The rest of the stroke stays, and so does the marker.
  expect((await pixel(page, 230, pen.y)).r).toBeGreaterThan(200);
  expect((await pixel(page, marker.x, marker.y)).a).toBeGreaterThan(90);

  await page.getByRole('button', { name: 'Deshacer' }).last().click();
  await until(page, pen, (px) => px.r > 200 && px.a === 255);
});

test('the eraser rubs out a stroke it jumps over, or passes within its width of', async ({
  page,
}) => {
  await openDrawing(page);
  await page.getByRole('button', { name: 'Rojo' }).click();
  const first = await stroke(page, 120);
  const second = await stroke(page, 300);
  await until(page, second, (px) => px.a === 255);

  await chooseEraser(page);
  // One move from well above the first stroke to well below it: no pointer
  // position the browser reports lies on the stroke.
  await drag(page, { x: 100, y: 60 }, { x: 100, y: 180 }, 1);
  await until(page, { x: 100, y: first.y }, (px) => px.a === 0);
  expect((await pixel(page, 220, first.y)).a).toBe(255);

  // A wide eraser drawn beside the second stroke, never on it.
  await page.getByRole('slider').fill('40');
  await drag(page, { x: 100, y: 285 }, { x: 140, y: 285 }, 4);
  await until(page, { x: 120, y: second.y }, (px) => px.a === 0);
  expect((await pixel(page, 220, second.y)).a).toBe(255);
});

test('a neon stroke keeps its glow where it was not rubbed out', async ({
  page,
}) => {
  await openDrawing(page);
  await page.getByRole('button', { name: 'Neón' }).click();
  await page.getByRole('button', { name: 'Verde' }).click();
  const neon = await stroke(page, 200);
  await until(page, { x: neon.x, y: neon.y + 7 }, (px) => px.a > 0);
  const before = await pixel(page, neon.x, neon.y + 7);

  await chooseEraser(page);
  await drag(page, { x: 70, y: 180 }, { x: 70, y: 220 }, 6);
  await until(page, { x: 70, y: neon.y }, (px) => px.a === 0);

  const after = await pixel(page, neon.x, neon.y + 7);
  expect(after.g).toBeGreaterThan(after.r);
  expect(after.a).toBeGreaterThan(before.a / 2);
});

test('undo puts erased strokes back in the order they were drawn', async ({
  page,
}) => {
  await openDrawing(page);
  // Red, then green across it at the same height: green lies on top.
  await page.getByRole('button', { name: 'Rojo' }).click();
  const under = await stroke(page, 200);
  await page.getByRole('button', { name: 'Verde' }).click();
  await stroke(page, 200);
  await until(page, under, (px) => px.g > px.r);

  await chooseEraser(page);
  await drag(page, { x: 160, y: 180 }, { x: 160, y: 220 }, 6);
  await until(page, under, (px) => px.a === 0);

  await page.getByRole('button', { name: 'Deshacer' }).last().click();
  await until(page, under, (px) => px.a === 255 && px.g > px.r);
});

/** Opens a post with its photo; gives what opens its painter. */
async function openPainter(page: Page) {
  await prepareComposerSession(page);
  await openComposer(page, 'post');
  await uploadFixture(page, FIXTURES.postImage);
  await waitEditPreviewReady(page, '4:5');
  const paint = page
    .getByRole('toolbar', { name: /Editar Medio/i })
    .getByRole('button', { name: 'Capa' });
  await paint.click();
  await page.getByRole('button', { name: 'Dibujar', exact: true }).click();
  await page.getByRole('button', { name: 'Rojo' }).click();
  return paint;
}

const finish = async (page: Page) => {
  await page.getByRole('button', { name: 'Listo' }).last().click();
  await waitEditPreviewReady(page, '4:5');
};

test('a drawing opens again with what was rubbed out of it still out', async ({
  page,
}) => {
  const paint = await openPainter(page);
  const red = await stroke(page, 120);
  await until(page, red, (px) => px.a === 255);

  await chooseEraser(page);
  await drag(page, { x: red.x, y: 90 }, { x: red.x, y: 150 }, 8);
  await until(page, red, (px) => px.a === 0);
  expect((await pixel(page, 230, red.y)).a).toBe(255);
  await finish(page);

  // Twice: what comes back is kept again as it was.
  for (let visit = 0; visit < 2; visit++) {
    await paint.click();
    await until(page, { x: 230, y: red.y }, (px) => px.r > 200 && px.a === 255);
    expect((await pixel(page, red.x, red.y)).a).toBe(0);
    await finish(page);
  }

  // Another stroke, discarded with back, is not there the next time.
  await paint.click();
  await page.getByRole('button', { name: 'Dibujar', exact: true }).click();
  const extra = await stroke(page, 200);
  await until(page, extra, (px) => px.a > 0);
  await page.goBack();
  await page
    .getByRole('dialog', { name: '¿Descartar los cambios?' })
    .getByRole('button', { name: 'Descartar' })
    .click();
  await waitEditPreviewReady(page, '4:5');
  await paint.click();
  await until(page, { x: 230, y: red.y }, (px) => px.a === 255);
  expect((await pixel(page, extra.x, extra.y)).a).toBe(0);
});

/** Whether the photo of the post is red at a point, once it was painted. */
function isRedInPicture(page: Page, x: number, y: number) {
  return editPreviewFrame(page)
    .locator('img')
    .first()
    .evaluate(
      async (img: HTMLImageElement, [px, py, width]) => {
        const bitmap = await createImageBitmap(
          await (await fetch(img.src)).blob(),
        );
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('No 2D context');
        ctx.drawImage(bitmap, 0, 0);
        const scale = bitmap.width / width;
        const [r, g, b] = ctx.getImageData(
          Math.round(px * scale),
          Math.round(py * scale),
          1,
          1,
        ).data;
        return r > 200 && g < 90 && b < 90;
      },
      [x, y, CANVAS_WIDTH] as const,
    );
}

for (const [screen, width, height] of [
  ['narrower', 360, 780],
  ['wider', 600, 960],
] as const) {
  test(`a drawing opened again on a ${screen} screen keeps its place, up to the edge, and so does the eraser`, async ({
    page,
  }) => {
    const paint = await openPainter(page);
    // Close to the right edge, and near the bottom of the post.
    const y = 460;
    await drag(page, { x: 200, y }, { x: 380, y }, 12);
    await until(page, { x: 375, y }, (px) => px.a === 255);
    await chooseEraser(page);
    await drag(page, { x: 300, y: 440 }, { x: 300, y: 480 }, 8);
    await until(page, { x: 300, y }, (px) => px.a === 0);
    await finish(page);

    await page.setViewportSize({ width, height });
    await paint.click();
    for (const x of [210, 270, 330, 375]) {
      await until(page, { x, y }, (px) => px.r > 200 && px.a > 230);
    }
    expect((await pixel(page, 300, y)).a).toBe(0);
    // The eraser rubs out what is under the finger, here too.
    await page.getByRole('button', { name: 'Dibujar', exact: true }).click();
    await chooseEraser(page);
    await drag(page, { x: 240, y: 440 }, { x: 240, y: 480 }, 8);
    await until(page, { x: 240, y }, (px) => px.a === 0);
    await finish(page);

    for (const x of [210, 270, 330, 375]) {
      expect(await isRedInPicture(page, x, y)).toBe(true);
    }
    for (const x of [240, 300]) {
      expect(await isRedInPicture(page, x, y)).toBe(false);
    }
  });
}
