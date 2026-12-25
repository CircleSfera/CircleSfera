import { expect, type Locator, type Page } from '@playwright/test';

/** The box of the short notice on screen, once it is at rest. */
export async function noticeBox(page: Page) {
  const notice = page.locator('.app-toast');
  await expect(notice).toBeVisible();
  // It slides in, its place is checked again while it is on screen, and it
  // slides out: it is measured in the page, once it is wholly seen and has not
  // moved for a while. A slow machine draws few frames, so some have to go by.
  return notice.evaluate(
    (element) =>
      new Promise<{ x: number; y: number; width: number; height: number }>(
        (resolve) => {
          let last = '';
          let since = 0;
          let frames = 0;
          const look = () => {
            const { x, y, width, height } = element.getBoundingClientRect();
            const now = [x, y, width, height].join();
            const moving =
              now !== last ||
              getComputedStyle(element).opacity !== '1' ||
              element
                .getAnimations()
                .some(({ playState }) => playState === 'running');
            if (moving) {
              last = now;
              since = performance.now();
              frames = 0;
            }
            frames++;
            if (frames > 5 && performance.now() - since > 400) {
              resolve({ x, y, width, height });
            } else {
              requestAnimationFrame(look);
            }
          };
          look();
        },
      ),
  );
}

/** How far a notice is above something, in px: it never covers it. */
export async function spaceAbove(page: Page, what: Locator) {
  const notice = await noticeBox(page);
  const box = await what.boundingBox();
  if (!box) throw new Error('nothing under the notice');
  return Math.round(box.y - (notice.y + notice.height));
}
