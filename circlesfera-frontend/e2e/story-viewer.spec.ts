import { expect, type Page, test } from '@playwright/test';
import {
  feedStory,
  openHomeWithStories,
  playStoriesOf,
  storyAtRest,
} from './helpers/stories';

/**
 * Watching stories in a real browser with the network stubbed: a story shows
 * whole on every screen, what can be tapped is where its author left it, and a
 * press that is not let go as usual does not leave it stopped.
 */

const box = async (page: Page, name: string) => {
  const found = await page.getByTestId(name).boundingBox();
  if (!found) throw new Error(`${name} is not on the screen`);
  return found;
};

const link = (x: number, y: number) => ({
  id: 'link',
  kind: 'LINK',
  settings: { url: 'https://shop.example/x', domain: 'shop.example' },
  x,
  y,
  scale: 1,
  rotation: 0,
});

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 360, height: 640 },
  { width: 1280, height: 800 },
]) {
  test(`a story shows whole at ${width}×${height}, with its link where it was placed`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await openHomeWithStories(page, [
      feedStory('s1', { stickers: [link(0.28, 0.2)] }),
    ]);
    await playStoriesOf(page, 'bea');

    // The frame is on the screen, 9:16, and the picture is all of it.
    const frame = await box(page, 'story-frame');
    expect(frame.x).toBeGreaterThanOrEqual(0);
    expect(frame.y).toBeGreaterThanOrEqual(0);
    expect(frame.x + frame.width).toBeLessThanOrEqual(width + 0.5);
    expect(frame.y + frame.height).toBeLessThanOrEqual(height + 0.5);
    expect(frame.width / frame.height).toBeCloseTo(9 / 16, 2);
    const picture = await page
      .getByTestId('story-frame')
      .getByAltText('Historia')
      .boundingBox();
    expect(picture?.width).toBeCloseTo(frame.width, 0);
    expect(picture?.height).toBeCloseTo(frame.height, 0);

    // The link is where its author left it, and opens from there.
    const at = {
      x: frame.x + frame.width * 0.78,
      y: frame.y + frame.height * 0.7,
    };
    const placed = await box(page, 'placed-sticker');
    expect(Math.abs(placed.x + placed.width / 2 - at.x)).toBeLessThan(1);
    expect(Math.abs(placed.y + placed.height / 2 - at.y)).toBeLessThan(1);
    await page.mouse.click(at.x, at.y);
    await expect(
      page.getByRole('dialog', { name: 'Vas a salir de CircleSfera' }),
    ).toBeVisible();
  });
}

test('on a phone the reply is under the story, not over it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHomeWithStories(page, [feedStory('s1')]);
  await playStoriesOf(page, 'bea');

  const frame = await box(page, 'story-frame');
  const reply = await page.getByPlaceholder('Responder...').boundingBox();
  expect(reply?.y).toBeGreaterThanOrEqual(frame.y + frame.height);
  expect((reply?.y ?? 0) + (reply?.height ?? 0)).toBeLessThanOrEqual(844);
});

/** How far the first story has gone, from 0 to 100. */
const progress = (page: Page) =>
  page
    .getByTestId('story-progress')
    .locator('> div > div')
    .first()
    .evaluate((bar: HTMLElement) => Number.parseFloat(bar.style.width));

test.describe('with a finger', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  /** Sends touches to the browser itself, as the screen does. */
  async function touches(page: Page) {
    const cdp = await page.context().newCDPSession(page);
    return (
      type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel',
      points: { x: number; y: number; id: number }[] = [],
    ) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  }

  /** Whether the story stands still for a while. */
  async function expectStopped(page: Page) {
    await expect
      .poll(async () => {
        const before = await progress(page);
        await page.evaluate(
          () => new Promise((resolve) => setTimeout(resolve, 250)),
        );
        return (await progress(page)) === before;
      })
      .toBe(true);
  }

  for (const [what, end] of [
    ['a press the browser takes for itself', 'cancel'],
    ['a second finger', 'second'],
    ['a press let go', 'up'],
  ] as const) {
    test(`${what} lets the story go on`, async ({ page }) => {
      await openHomeWithStories(page, [
        feedStory('s2'),
        feedStory('s1', {
          createdAt: new Date(Date.now() - 3_600_000).toISOString(),
        }),
      ]);
      await playStoriesOf(page, 'bea');
      const touch = await touches(page);
      const finger = { x: 200, y: 400, id: 1 };
      await touch('touchStart', [finger]);
      await expectStopped(page);
      const stoppedAt = await progress(page);

      if (end === 'cancel') await touch('touchCancel');
      else if (end === 'up') await touch('touchEnd');
      else await touch('touchStart', [finger, { x: 100, y: 500, id: 2 }]);

      await expect.poll(() => progress(page)).toBeGreaterThan(stoppedAt);
      if (end === 'second') await touch('touchEnd');
      // Up to its end, where the next one comes in.
      await expect(
        page.getByText('Historia 2 de 2 de bea', { exact: true }),
      ).toBeAttached({ timeout: 10_000 });
    });
  }

  test('a long press reaches no picture the phone could offer to save', async ({
    page,
  }) => {
    await openHomeWithStories(page, [feedStory('s1')]);
    await playStoriesOf(page, 'bea');
    const { onPicture, menu } = await page.evaluate(() => {
      const frame = document.querySelector('[data-testid="story-frame"]');
      if (!frame) throw new Error('no story');
      const { left, top, width, height } = frame.getBoundingClientRect();
      const picture = frame.querySelector('img[alt="Historia"]');
      let reached = 0;
      for (let i = 1; i < 20; i++) {
        for (let j = 1; j < 20; j++) {
          const at = document.elementFromPoint(
            left + (width * i) / 20,
            top + (height * j) / 20,
          );
          if (at === picture) reached += 1;
        }
      }
      return {
        onPicture: reached,
        // Whether the menu of a long press would open.
        menu: document
          .elementFromPoint(left + width / 2, top + height / 2)
          ?.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
          ),
      };
    });
    expect(onPicture).toBe(0);
    expect(menu).toBe(false);
  });
});

test('the stories of a person play in the order they were published, from the first one not seen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const ago = (hours: number) =>
    new Date(Date.now() - hours * 3_600_000).toISOString();
  // The newest first, as the server gives them.
  await openHomeWithStories(page, [
    feedStory('b3', { createdAt: ago(1) }),
    feedStory('c1', { profileId: 'carla', createdAt: ago(2) }),
    feedStory('b2', { createdAt: ago(3) }),
    feedStory('b1', { createdAt: ago(5), isViewed: true }),
  ]);
  await playStoriesOf(page, 'bea');
  const position = (text: string) =>
    expect(page.getByText(text, { exact: true })).toBeAttached();
  const shown = () =>
    page
      .getByTestId('story-frame')
      .getByAltText('Historia')
      .evaluate((img: HTMLImageElement) => img.src);

  await position('Historia 2 de 3 de bea');
  expect(await shown()).toContain('b2');
  await expect(page.getByTestId('story-progress').locator('> div')).toHaveCount(
    3,
  );

  await page.mouse.click(300, 400);
  await storyAtRest(page);
  await position('Historia 3 de 3 de bea');
  expect(await shown()).toContain('b3');

  // Then the next person's, with a bar for each of theirs only.
  await page.mouse.click(300, 400);
  await storyAtRest(page);
  await position('Historia 1 de 1 de carla');
});
