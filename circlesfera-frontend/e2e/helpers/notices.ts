import { expect, type Locator, type Page } from '@playwright/test';

/** The box of the short notice on screen, once it is at rest. */
export async function noticeBox(page: Page) {
  const notice = page.locator('.app-toast');
  await expect(notice).toBeVisible();
  let last = '';
  await expect
    .poll(async () => {
      const now = JSON.stringify(await notice.boundingBox());
      const still = now === last;
      last = now;
      return still;
    })
    .toBe(true);
  const box = await notice.boundingBox();
  if (!box) throw new Error('no notice on screen');
  return box;
}

/** How far a notice is above something, in px: it never covers it. */
export async function spaceAbove(page: Page, what: Locator) {
  const notice = await noticeBox(page);
  const box = await what.boundingBox();
  if (!box) throw new Error('nothing under the notice');
  return Math.round(box.y - (notice.y + notice.height));
}
