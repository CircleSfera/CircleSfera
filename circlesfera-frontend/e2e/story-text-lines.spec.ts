import { expect, type Page, test } from '@playwright/test';
import { prepareComposerSession } from './helpers/composer';
import {
  keepSentFiles,
  linesOf,
  type TextLine,
  whiteLines,
} from './helpers/picture';

/**
 * A text keeps the lines it was written in once it is on the story and in the
 * picture that is shared, in a real browser on a phone (390×844). The picture
 * is read back pixel by pixel.
 */
test.use({ viewport: { width: 390, height: 844 } });

const EDITOR = '[data-testid="story-text-editor"] [role="textbox"]';
const PIECE = '[data-testid="story-element"]';

async function writeText(page: Page) {
  await prepareComposerSession(page);
  await keepSentFiles(page);
  await page.goto('/create?mode=story');
  await page.getByRole('button', { name: /Crear Historia de Texto/ }).click();
  await page.getByRole('button', { name: 'Texto', exact: true }).click();
  await expect(page.locator(EDITOR)).toBeFocused();
}

/** The same lines, from the first of them: a story is not where the text was. */
function expectSameLines(lines: TextLine[], as: TextLine[], within: number) {
  expect(lines).toHaveLength(as.length);
  for (const [i, line] of lines.entries()) {
    expect(Math.abs(line.left - as[i].left)).toBeLessThanOrEqual(within);
    expect(Math.abs(line.right - as[i].right)).toBeLessThanOrEqual(within);
  }
}

for (const { text, style, align, lines } of [
  { text: 'Feliz cumpleaños Lucía', lines: 1 },
  { text: 'Hola a todos', lines: 1 },
  {
    text: 'Feliz cumpleaños Lucía, que lo pases genial con toda la familia en la playa',
    lines: 3,
  },
  {
    text: 'Nos vemos el sábado en la plaza a las ocho, traed algo para cenar',
    style: 'Caja suave',
    align: 'Alinear a la izquierda',
    lines: 3,
  },
]) {
  test(`"${text}" keeps its lines on the story and in its picture`, async ({
    page,
  }) => {
    await writeText(page);
    await page.keyboard.type(text);
    if (style) {
      await page.getByRole('button', { name: 'Estilos del texto' }).click();
      await page.getByRole('button', { name: style }).click();
    }
    if (align) await page.getByRole('button', { name: align }).click();
    // In its own letters, which are asked for as they are first used.
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const written = await linesOf(page, EDITOR);
    expect(written).toHaveLength(lines);

    await page.getByRole('button', { name: 'Listo' }).click();
    await expect(page.locator(PIECE)).toHaveCount(1);
    const onStory = await linesOf(page, PIECE);
    expectSameLines(onStory, written, 1);

    await page
      .getByRole('button', { name: 'Tu historia', exact: true })
      .click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { sentFiles: unknown[] }).sentFiles.length,
        ),
      )
      .toBe(1);
    // A letter leaves a little room at its sides, which has no pixels.
    expectSameLines(
      await whiteLines(
        page,
        onStory.map((line) => line.middle),
        390,
      ),
      onStory,
      5,
    );
  });
}

test('a text as wide as the story is shared whole with the drawing tools open, where it was', async ({
  page,
}) => {
  await writeText(page);
  await page.keyboard.type('Feliz cumpleaños Lucía, que lo pases genial');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.getByRole('button', { name: 'Listo' }).click();
  const atRest = await linesOf(page, PIECE);
  // Close to both edges of the story, 390 px wide.
  expect(Math.max(...atRest.map((line) => line.right))).toBeGreaterThan(140);

  // The tools make the canvas smaller, and the text with it.
  await page.getByRole('button', { name: 'Dibujar', exact: true }).click();
  const canvas = page.getByTestId('story-canvas');
  await expect
    .poll(async () => (await canvas.boundingBox())?.width ?? 390)
    .toBeLessThan(350);
  const shown = ((await canvas.boundingBox())?.width ?? 0) / 390;
  const smaller = await linesOf(page, PIECE);
  expectSameLines(
    smaller.map((line) => ({
      middle: line.middle / shown,
      left: line.left / shown,
      right: line.right / shown,
    })),
    atRest,
    2,
  );

  await page.getByRole('button', { name: 'Tu historia', exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { sentFiles: unknown[] }).sentFiles.length,
      ),
    )
    .toBe(1);
  expectSameLines(
    await whiteLines(
      page,
      atRest.map((line) => line.middle),
      390,
    ),
    atRest,
    5,
  );
});

test('a text is written at the size it has among the others on a short screen, and keeps its lines when opened and left', async ({
  page,
}) => {
  await writeText(page);
  await page.keyboard.type('Feliz cumpleaños Lucía, que lo pases genial');
  await page.getByRole('button', { name: 'Listo' }).click();
  const piece = page.locator(PIECE);
  await expect(piece).toBeVisible();
  const lines = await linesOf(page, PIECE);

  // Short enough that the canvas gives up room to the text tools.
  await page.setViewportSize({ width: 390, height: 600 });
  const widthOf = (selector: string) =>
    page.locator(selector).evaluate((el) => el.getBoundingClientRect().width);
  const resting = await widthOf('[data-testid="story-canvas"]');
  await piece.click();
  await expect(page.locator(EDITOR)).toBeFocused();
  await expect
    .poll(async () => (await widthOf('[data-testid="story-canvas"]')) / resting)
    .toBeLessThan(0.9);
  await expect
    .poll(async () => {
      const shown = (await widthOf('[data-testid="story-canvas"]')) / resting;
      const drawn = await page
        .getByTestId('story-text-editor')
        .evaluate(
          (el) =>
            el.getBoundingClientRect().width / (el as HTMLElement).offsetWidth,
        );
      return Math.abs(shown - drawn);
    })
    .toBeLessThan(0.02);
  if (process.env.STORY_SHOTS) {
    await page.screenshot({ path: `${process.env.STORY_SHOTS}/short.png` });
  }

  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(piece).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(async () => (await linesOf(page, PIECE)).length)
    .toBe(lines.length);
});
