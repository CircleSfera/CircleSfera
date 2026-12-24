import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  prepareAuthenticatedSession,
  testPost,
  testProfile,
} from './helpers/session';

// What is written to stay on screen while the page is scrolled does stay. A
// container around it that scrolls on its own would take it away with the
// page.
const SHOTS = process.env.STAY_SHOTS;

async function staysAt(page: Page, part: Locator, top: number, name: string) {
  await expect(part).toBeVisible();
  // Over the content: a side menu scrolls by itself under the pointer.
  const width = page.viewportSize()?.width ?? 0;
  await page.mouse.move(width * 0.6, 400);
  await page.mouse.wheel(0, 900);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(300);
  await expect
    .poll(async () => Math.round((await part.boundingBox())?.y ?? -1))
    .toBe(top);
  // Nor may the page move sideways.
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

for (const [name, viewport] of [
  ['phone', { width: 390, height: 844 }],
  ['desktop', { width: 1280, height: 800 }],
] as const) {
  test(`the bar of a legal page, on a ${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await prepareAuthenticatedSession(page);
    await page.goto('/privacy');
    await staysAt(page, page.locator('header'), 0, `${name}-legal`);
  });
}

test.describe('on a desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  // The notice of an email not verified goes with the page: it would cover
  // what stays at the top.
  test('the bar of a legal page, with the email not verified', async ({
    page,
  }) => {
    await prepareAuthenticatedSession(page);
    await page.route(/api\/v1\/profiles\/me(\?|$)/, (route) =>
      route.fulfill({
        status: 200,
        json: { ...testProfile(), emailConfirmed: false },
      }),
    );
    await page.goto('/privacy');
    await expect(
      page.getByRole('button', { name: /reenviar|resend/i }),
    ).toBeInViewport();
    await staysAt(page, page.locator('header'), 0, 'legal-unverified');
    // Asked of the point itself: a click would scroll the page to reach it.
    const back = page.locator('header').getByRole('button');
    expect(
      await back.evaluate((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        const there = document.elementFromPoint(x + width / 2, y + height / 2);
        return button.contains(there);
      }),
    ).toBe(true);
  });

  test('the menu of the settings', async ({ page }) => {
    await prepareAuthenticatedSession(page);
    await page.goto('/accounts/privacy');
    // A section long enough to scroll.
    await expect(page.locator('main nav')).toBeVisible();
    await page.addStyleTag({ content: 'main nav { min-height: 2400px }' });
    const menu = page.locator('main nav > div');
    await staysAt(page, menu, 24, 'settings');
    // Its last entry is in reach without going to the end of the page.
    const last = menu.getByRole('link').last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    expect(await page.evaluate(() => scrollY)).toBeLessThan(1000);
  });

  test('the people suggested beside the feed', async ({ page }) => {
    await prepareAuthenticatedSession(page);
    await page.route('**/api/v1/feed**', (route) =>
      route.fulfill({
        status: 200,
        json: {
          data: Array.from({ length: 6 }, (_, i) =>
            testPost({ id: `post-${i}`, caption: `Post ${i}` }),
          ),
          meta: { total: 6, page: 1, limit: 10, totalPages: 1 },
        },
      }),
    );
    await page.route('**/api/v1/users/suggestions**', (route) =>
      route.fulfill({
        status: 200,
        json: ['ana', 'leo', 'mar'].map((username) => ({
          id: `user-${username}`,
          profile: {
            id: `profile-${username}`,
            username,
            fullName: username,
            avatar: null,
          },
        })),
      }),
    );
    await page.goto('/');
    await expect(page.getByText('Post 0')).toBeVisible();
    await staysAt(page, page.locator('aside').last(), 80, 'home');
  });
});
