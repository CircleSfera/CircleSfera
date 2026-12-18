import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { prepareComposerSession } from './helpers/composer';
import { testPost } from './helpers/session';

/**
 * Every stored file needs a session. A tab comes back after its access
 * cookie ran out: the app renews the session at once, and the photo of the
 * page, asked for before the renewal ends, is refused. It is asked for once
 * more after the renewal and shows; a photo refused for itself is asked for
 * twice at most, never in a loop.
 */
const PHOTO = readFileSync(new URL('./fixtures/post-4x5.jpg', import.meta.url));

async function openPostWith(page: Page, refuseUntilRenewed: boolean) {
  await prepareComposerSession(page);
  let renewals = 0;
  let asked = 0;
  // The renewal answers only once the photo was first asked for, so the
  // photo is always asked for with the cookie that ran out, however slowly
  // the page loads.
  let photoAsked = () => {};
  const firstPhotoRequest = new Promise<void>((done) => {
    photoAsked = done;
  });
  await page.route('**/auth/refresh', async (route) => {
    await firstPhotoRequest;
    renewals += 1;
    await route.fulfill({
      status: 200,
      json: { message: 'Tokens refreshed' },
    });
  });
  // On the app's own address, as in production.
  await page.route('**/uploads/session-photo.jpg', (route) => {
    asked += 1;
    photoAsked();
    if (refuseUntilRenewed && renewals > 0) {
      return route.fulfill({
        status: 200,
        contentType: 'image/jpeg',
        body: PHOTO,
      });
    }
    return route.fulfill({ status: 403, body: '' });
  });
  const origin = new URL(test.info().project.use.baseURL ?? '').origin;
  await page.route('**/api/v1/posts/post-1', (route) =>
    route.fulfill({
      status: 200,
      json: testPost({
        caption: 'Foto con sesión',
        media: [
          {
            id: 'media-1',
            url: `${origin}/uploads/session-photo.jpg`,
            type: 'image',
            order: 0,
          },
        ],
      }),
    }),
  );
  await page.route(/api\/v1\/.*comments/, (route) =>
    route.fulfill({
      status: 200,
      json: { data: [], meta: { total: 0, page: 1, limit: 10, totalPages: 0 } },
    }),
  );
  await page.goto('/p/post-1');
  await expect(photo(page)).toBeAttached();
  return { renewals: () => renewals, asked: () => asked };
}

function photo(page: Page) {
  return page.locator('img[src*="/uploads/session-photo.jpg"]').first();
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  test.describe(`at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });

    test('a photo refused until the session is renewed shows after one more try', async ({
      page,
    }) => {
      const counts = await openPostWith(page, true);

      await expect
        .poll(() =>
          photo(page).evaluate((img: HTMLImageElement) => img.naturalWidth),
        )
        .toBeGreaterThan(0);
      expect(counts.renewals()).toBeGreaterThanOrEqual(1);
      expect(counts.asked()).toBe(2);
      await page.screenshot({
        path: test.info().outputPath(`media-session-${viewport.width}.png`),
      });
    });

    test('a photo refused for itself is asked for twice at most', async ({
      page,
    }) => {
      const counts = await openPostWith(page, false);

      await expect.poll(() => counts.asked()).toBe(2);
      await page.waitForTimeout(1500);
      expect(counts.asked()).toBe(2);
      expect(
        await photo(page).evaluate((img: HTMLImageElement) => img.naturalWidth),
      ).toBe(0);
    });
  });
}
