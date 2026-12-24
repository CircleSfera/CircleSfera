import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, type Page, type TestInfo, test } from '@playwright/test';
import { cameraWithScene } from './helpers/camera';
import { prepareComposerSession } from './helpers/composer';
import { keepSentFiles, paintOf, sentVideoLengths } from './helpers/picture';

/**
 * A Frame recorded in clips, in a real browser with its test camera: the
 * clips are trimmed and ordered, sent, put together on the server (stubbed),
 * and the Frame goes on to its caption; back from the caption returns to
 * the clips as they were.
 */
test.use({
  permissions: ['camera', 'microphone'],
  launchOptions: cameraWithScene(),
});

const FRAME_VIDEO = fs.readFileSync(
  path.join(import.meta.dirname, 'fixtures', 'frame-20s.mp4'),
);

async function stubAssembly(page: Page) {
  const sent = { clips: 0, assembly: [] as unknown[] };
  await page.route('**/api/v1/uploads/frames/clips', async (route) => {
    sent.clips++;
    await route.fulfill({
      status: 201,
      json: { url: `/uploads/clip-${sent.clips}.webm`, type: 'video' },
    });
  });
  await page.route('**/api/v1/uploads/frames', async (route) => {
    sent.assembly.push(route.request().postDataJSON());
    await route.fulfill({ status: 202, json: { id: 'frame-job' } });
  });
  let asked = 0;
  await page.route('**/api/v1/uploads/frames/frame-job', async (route) => {
    asked++;
    await route.fulfill({
      json:
        asked < 3
          ? { status: 'PENDING' }
          : { status: 'READY', url: '/uploads/frame.mp4' },
    });
  });
  await page.route('**/uploads/frame.mp4', (route) =>
    route.fulfill({ body: FRAME_VIDEO, contentType: 'video/mp4' }),
  );
  return sent;
}

async function recordClip(page: Page, ms: number) {
  await page
    .getByRole('button', { name: 'Grabar o parar, o mantener para grabar' })
    .click();
  await page.waitForTimeout(ms);
  await page.getByRole('button', { name: 'Grabando' }).click();
}

const PHONE = { width: 390, height: 844 };
const COMPUTER = { width: 1280, height: 800 };

/** A screenshot on the phone, and the same screen on a computer's width. */
async function capture(page: Page, name: string, info: TestInfo) {
  await page.screenshot({ path: info.outputPath(`${name}-390.png`) });
  await page.setViewportSize(COMPUTER);
  await page.screenshot({ path: info.outputPath(`${name}-1280.png`) });
  await page.setViewportSize(PHONE);
}

// Clips are recorded with a phone's camera: a computer picks a video from
// its gallery instead. The screens after it are looked at on both widths.
test('a Frame recorded in clips is put together and goes on to its caption', async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize(PHONE);
  await prepareComposerSession(page);
  const sent = await stubAssembly(page);
  await keepSentFiles(page);
  await page.goto('/create?mode=frame');

  await expect(page.locator('[data-testid="story-capture"] video')).toBeVisible(
    {
      timeout: 15_000,
    },
  );
  await recordClip(page, 8500);
  await recordClip(page, 8500);
  await page.getByRole('button', { name: 'Seguir con los clips' }).click();

  const editor = page.getByTestId('frame-clips-editor');
  await expect(editor).toBeVisible();
  await capture(page, 'clips-editor', info);
  // The trim bar draws the chosen clip's frames.
  await expect
    .poll(() => editor.locator('img').count(), { timeout: 10_000 })
    .toBeGreaterThan(0);
  await expect(editor.getByText('Clip 1 de 2')).toBeVisible();
  await page.getByRole('button', { name: 'Clip siguiente' }).click();
  await expect(editor.getByText('Clip 2 de 2')).toBeVisible();

  // The order: the second clip's card dragged above the first by its grip.
  await page.getByRole('button', { name: 'Ordenar' }).click();
  const order = page.getByTestId('frame-clips-order');
  await expect(order).toBeVisible();
  await expect
    .poll(() => order.locator('img').count(), { timeout: 10_000 })
    .toBe(2);
  await capture(page, 'order', info);
  const grip = page.getByRole('button', { name: 'Mover Clip 2 de 2' });
  const box = await grip.boundingBox();
  if (!box) throw new Error('No grip');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y - 120, { steps: 8 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Listo' }).click();
  // The clip shown is still the one that was: first now.
  await expect(editor.getByText('Clip 1 de 2')).toBeVisible();
  await capture(page, 'clips-editor-after-order', info);

  // The clip shown, trimmed by dragging its start: a drag gives any fraction
  // of a millisecond, and the server takes whole ones only.
  const handle = page.getByRole('slider', { name: 'Inicio del clip' });
  // Once the panel of the order has gone, and the handle is still.
  await handle.hover();
  const start = await handle.boundingBox();
  if (!start) throw new Error('No trim handle');
  const at = { x: start.x + start.width / 2, y: start.y + start.height / 2 };
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 17, at.y, { steps: 5 });
  await page.mouse.up();
  await expect(handle).not.toHaveAttribute('aria-valuenow', '0');
  await capture(page, 'clips-editor-trimmed', info);

  // One filter for the whole Frame: a swipe across the video, then the
  // strip and its strength.
  const video = page.getByTestId('frame-clips-video');
  const shown = await video.boundingBox();
  if (!shown) throw new Error('No video');
  await page.mouse.move(
    shown.x + shown.width * 0.8,
    shown.y + shown.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    shown.x + shown.width * 0.2,
    shown.y + shown.height / 2,
    {
      steps: 6,
    },
  );
  await page.mouse.up();
  await expect(editor.getByText('Clarendon')).toBeVisible();
  await page.getByRole('button', { name: 'Filtros' }).click();
  await expect(page.getByTestId('frame-filter-panel')).toBeVisible();
  await page.getByRole('button', { name: 'Moon' }).click();
  await page.getByRole('slider', { name: /Intensidad/ }).fill('60');
  // The borders take a moment to change colour.
  await page.waitForTimeout(300);
  await capture(page, 'filters', info);
  await page.getByRole('button', { name: 'Hecho' }).click();
  await editor.getByRole('button', { name: 'Siguiente', exact: true }).click();

  await expect(page.getByTestId('frame-assembly-progress')).toBeVisible();
  await capture(page, 'assembling', info);

  // The caption of the Frame, with the video put together.
  await expect(page.getByTestId('content-composer')).toBeVisible({
    timeout: 20_000,
  });
  await capture(page, 'caption', info);
  expect(sent.clips).toBe(2);
  expect(sent.assembly).toEqual([
    {
      clips: [
        {
          url: '/uploads/clip-1.webm',
          startMs: expect.any(Number),
          endMs: expect.any(Number),
        },
        expect.objectContaining({ url: '/uploads/clip-2.webm', startMs: 0 }),
      ],
      // Moon at 60 %, as whole numbers.
      look: { grayscale: 60, brightness: 106, contrast: 106 },
    },
  ]);

  const [{ clips }] = sent.assembly as {
    clips: { startMs: number; endMs: number }[];
  }[];
  expect(clips[0].startMs).toBeGreaterThan(0);
  for (const { startMs, endMs } of clips) {
    expect([startMs, endMs].every(Number.isInteger)).toBe(true);
  }

  // Each clip ends where its own file does, not where the clock said.
  const lengths = await sentVideoLengths(page);
  expect(clips.map((c) => c.endMs)).toEqual(lengths.map(Math.floor));

  // Back from the caption: the clips, in the order chosen.
  await page
    .getByRole('button', { name: /atrás|volver/i })
    .first()
    .click();
  await expect(editor).toBeVisible();
});

// Over a Frame's video go text, drawing and emoji stickers; the interactive
// stickers (polls, questions and the rest) are Stories' own.
test('a Frame takes emoji stickers over its video, and no interactive one', async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  await page.setViewportSize(PHONE);
  await prepareComposerSession(page);
  await page.goto('/create?mode=frame');
  await expect(page.locator('[data-testid="story-capture"] video')).toBeVisible(
    { timeout: 15_000 },
  );
  await recordClip(page, 8500);
  await recordClip(page, 8500);
  await page.getByRole('button', { name: 'Seguir con los clips' }).click();
  await page.getByRole('button', { name: 'Texto y dibujo' }).click();

  const tools = page.getByRole('toolbar');
  await tools.getByRole('button', { name: 'Stickers' }).click();
  await expect(page.getByRole('region', { name: 'Interactivos' })).toHaveCount(
    0,
  );
  await page.getByRole('button', { name: '🔥', exact: true }).first().click();
  await expect(page.getByTestId('story-element')).toHaveCount(1);
  await expect(page.getByTestId('story-element')).toContainText('🔥');
  await capture(page, 'frame-sticker', info);
});

/** The clips editor, with two clips recorded that together make a Frame. */
async function openClips(page: Page) {
  await page.setViewportSize(PHONE);
  await prepareComposerSession(page);
  const sent = await stubAssembly(page);
  // Come from another screen, where one step back would lead.
  await page.goto('/frames');
  await page.goto('/create?mode=frame');
  await expect(page.locator('[data-testid="story-capture"] video')).toBeVisible(
    { timeout: 15_000 },
  );
  await recordClip(page, 8500);
  await recordClip(page, 8500);
  await page.getByRole('button', { name: 'Seguir con los clips' }).click();
  const editor = page.getByTestId('frame-clips-editor');
  await expect(editor).toBeVisible();
  return { editor, sent };
}

/** A sticker on the painter, left selected, as it is once it is added. */
async function addSticker(page: Page, sticker: string) {
  await page
    .getByRole('toolbar')
    .getByRole('button', { name: 'Stickers' })
    .click();
  await page
    .getByRole('button', { name: sticker, exact: true })
    .first()
    .click();
}

/** A straight red stroke across the painter. */
async function draw(page: Page) {
  await page.getByRole('button', { name: 'Dibujar', exact: true }).click();
  await page.getByRole('button', { name: 'Rojo' }).click();
  const box = await page.getByTestId('story-drawing').boundingBox();
  if (!box) throw new Error('No drawing area');
  await page.mouse.move(box.x + 60, box.y + 90);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 60, box.y + 90, { steps: 12 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Dibujar', exact: true }).click();
}

const layerPaint = async (page: Page) =>
  paintOf(
    page,
    (await page.getByTestId('frame-clips-layer').getAttribute('src')) ?? '',
  );

test('what is painted stays over the clips as it was done, and discarding a visit to the painter changes nothing', async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  const { editor, sent } = await openClips(page);
  await page.getByRole('button', { name: 'Texto y dibujo' }).click();
  await draw(page);
  await addSticker(page, '🔥');
  await expect(page.getByTestId('story-element-selected')).toBeVisible();
  await page.getByRole('button', { name: 'Listo' }).last().click();

  // The picture has the sticker and the stroke, and no mark of what was
  // selected while it was made.
  const layer = page.getByTestId('frame-clips-layer');
  await expect(layer).toBeVisible();
  const first = await layerPaint(page);
  expect(first.red).toBeGreaterThan(500);
  expect(first.painted).toBeGreaterThan(first.red);
  expect(first.mark).toBe(0);

  // Another visit, discarded: the painter asks, and opens again on what
  // there was before it.
  const edit = page.getByRole('button', { name: 'Editar texto y dibujo' });
  await edit.click();
  await expect(page.getByTestId('story-element')).toHaveCount(1);
  await addSticker(page, '❤️');
  await expect(page.getByTestId('story-element')).toHaveCount(2);
  await page.goBack();
  const question = page.getByRole('dialog');
  await expect(question).toContainText('¿Descartar los cambios?');
  await page.waitForTimeout(400);
  await capture(page, 'discard-changes', info);
  await question.getByRole('button', { name: 'Descartar' }).click();
  await expect(editor.getByText('Clip 1 de 2')).toBeVisible();

  await edit.click();
  await expect(page.getByTestId('story-element')).toHaveCount(1);
  await capture(page, 'painter-again', info);
  // With nothing changed it asks nothing.
  await page
    .getByTestId('story-composer')
    .getByRole('button', { name: 'Cerrar', exact: true })
    .click();
  await expect(page.getByTestId('story-composer')).toHaveCount(0);
  // Done again as it is, the picture still has the stroke of the first visit.
  await edit.click();
  await expect(page.getByTestId('story-element')).toHaveCount(1);
  await page.getByRole('button', { name: 'Listo' }).last().click();
  await expect(page.getByTestId('story-composer')).toHaveCount(0);
  // The picture before it goes away when this one is there: one read in
  // between is asked for again.
  await expect
    .poll(() =>
      layerPaint(page).then(
        ({ red }) => red,
        () => null,
      ),
    )
    .toBe(first.red);

  // On to the caption and back: it is still there, over the video.
  await editor.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await expect(page.getByTestId('content-composer')).toBeVisible({
    timeout: 20_000,
  });
  await page.goBack();
  await expect(layer).toBeVisible();
  expect(await layer.boundingBox()).toEqual(
    await page.getByTestId('frame-clips-video').boundingBox(),
  );
  // The strip under the video has its frames.
  await expect
    .poll(() => editor.locator('img').count(), { timeout: 10_000 })
    .toBeGreaterThan(1);
  await capture(page, 'painted-back', info);

  // On again with nothing changed: the same Frame, not made a second time.
  await editor.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await expect(page.getByTestId('content-composer')).toBeVisible();
  expect(sent.assembly).toHaveLength(1);
});

test('back goes a step at a time and asks before the clips are lost, and so do the links of the sidebar', async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  const { editor } = await openClips(page);
  const question = page.getByRole('dialog');
  const next = editor.getByRole('button', { name: 'Siguiente', exact: true });

  // The X and back ask the same; no answer loses the clips.
  await editor.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await expect(question).toContainText('¿Descartar los clips?');
  // The question takes a moment to come in.
  await page.waitForTimeout(400);
  await capture(page, 'discard', info);
  await question.getByRole('button', { name: 'Cancelar' }).click();
  await page.goBack();
  await expect(question).toContainText('¿Descartar los clips?');
  await question.getByRole('button', { name: 'Cancelar' }).click();
  await expect(editor.getByText('Clip 1 de 2')).toBeVisible();

  // While the Frame is put together, back asks before giving up.
  await page.route('**/api/v1/uploads/frames/frame-job', (route) =>
    route.fulfill({ json: { status: 'PENDING' } }),
  );
  await next.click();
  await expect(page.getByTestId('frame-assembly-progress')).toBeVisible();
  await page.goBack();
  await expect(question).toContainText('¿Dejar de montar tu Frame?');
  await page.waitForTimeout(400);
  await capture(page, 'stop-assembly', info);
  await question.getByRole('button', { name: 'Dejar de montarlo' }).click();
  await expect(editor.getByText('Clip 1 de 2')).toBeVisible();

  // On a computer, the sidebar asks too, from the clips and from the caption.
  await page.setViewportSize(COMPUTER);
  const sidebar = page.getByRole('navigation', {
    name: 'Navegación principal',
  });
  const explore = sidebar.getByRole('link', { name: 'Buscar' });
  await explore.click();
  await expect(question).toContainText('¿Descartar los clips?');
  await question.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page).toHaveURL(/\/create/);

  await page.unroute('**/api/v1/uploads/frames/frame-job');
  await page.route('**/api/v1/uploads/frames/frame-job', (route) =>
    route.fulfill({ json: { status: 'READY', url: '/uploads/frame.mp4' } }),
  );
  await next.click();
  const caption = page.getByTestId('content-composer');
  await expect(caption).toBeVisible({ timeout: 20_000 });
  await sidebar.getByRole('button', { name: 'Crear' }).click();
  await page
    .getByTestId('create-bottom-sheet')
    .getByRole('button', { name: 'Publicación' })
    .first()
    .click();
  await expect(page.getByTestId('create-bottom-sheet')).toHaveCount(0);
  await expect(question).toContainText('¿Descartar los clips?');
  await page.waitForTimeout(400);
  await page.screenshot({ path: info.outputPath('leave-caption-1280.png') });
  await question.getByRole('button', { name: 'Cancelar' }).click();
  await expect(caption).toBeVisible();

  // Told to, it goes, and one back from there is the camera, not a dead step.
  await explore.click();
  await question.getByRole('button', { name: 'Descartar' }).click();
  await expect(page).toHaveURL(/\/explore$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/create/);
  await page.goBack();
  await expect(page).toHaveURL(/\/frames$/);
});

test('discarding the clips goes to the camera, and one step back from there leaves', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await openClips(page);
  await page.goBack();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Descartar' })
    .click();
  await expect(page.getByTestId('story-capture')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => Boolean(history.state?.backGuard)))
    .toBe(false);
  await page.goBack();
  await expect(page).toHaveURL(/\/frames$/);
});

test('clips still on the camera are not lost without asking', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize(PHONE);
  await prepareComposerSession(page);
  await page.goto('/frames');
  await page.goto('/create?mode=frame');
  const camera = page.getByTestId('story-capture');
  await expect(camera.locator('video')).toBeVisible({ timeout: 15_000 });
  await recordClip(page, 1500);
  const undo = page.getByRole('button', { name: 'Borrar el último clip' });
  await expect(undo).toBeVisible();

  const question = page.getByRole('dialog', { name: '¿Descartar los clips?' });
  const keep = question.getByRole('button', { name: 'Cancelar' });
  await camera.getByRole('button', { name: 'Cerrar la cámara' }).click();
  await keep.click();
  await page.goBack();
  await keep.click();
  await expect(undo).toBeVisible();

  // Closing the tab asks too, in the browser's own words.
  const asked = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const dialog = await asked;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
  await expect(undo).toBeVisible();

  await page.goBack();
  await question.getByRole('button', { name: 'Descartar' }).click();
  await expect(page).toHaveURL(/\/frames$/);
});
