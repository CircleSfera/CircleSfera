import { expect, type Page, test } from '@playwright/test';
import { prepareGuestSession } from './helpers/session';

/**
 * No box of the public pages (a card, a field, a panel, a button) runs from
 * one side to the other: each is as wide as what it holds, in the middle.
 */
const PAGES = [
  '/',
  '/features',
  '/features/feed',
  '/principles',
  '/pricing',
  '/help',
  '/support',
  '/privacy',
  '/accounts/login',
  '/accounts/signup',
  '/forgot-password',
  '/reset-password?token=abc',
];

const PLAN = {
  priceCents: 499,
  yearlyPriceCents: 4990,
  currency: 'EUR',
  interval: 'month',
  forAccountType: null,
  addOn: false,
};

// The notice of cookies, which only who comes for the first time sees.
for (const [label, viewport, limit] of [
  ['phone', { width: 390, height: 844 }, 330],
  ['desktop', { width: 1280, height: 800 }, 480],
] as const) {
  test(`the notice of cookies on a ${label}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    const notice = page.locator('[aria-labelledby="cookie-consent-title"]');
    await expect(notice).toBeVisible();
    expect(await wideBoxes(page, limit)).toEqual([]);
  });
}

async function wideBoxes(page: Page, limit: number) {
  return page.evaluate((max) => {
    const seen = (colour: string) => !/, 0\)$|^transparent$/.test(colour);
    return [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((element) => {
        const style = getComputedStyle(element);
        const drawn =
          seen(style.backgroundColor) ||
          (Number.parseFloat(style.borderTopWidth) > 0 &&
            seen(style.borderTopColor));
        return (
          drawn &&
          Number.parseFloat(style.borderTopLeftRadius) >= 8 &&
          style.visibility !== 'hidden' &&
          element.getBoundingClientRect().width > max
        );
      })
      .map(
        (element) =>
          `${element.tagName} ${Math.round(element.getBoundingClientRect().width)} ${element.className}`,
      );
  }, limit);
}

for (const [label, viewport, limit] of [
  // 342 px are left between the margins of a phone.
  ['phone', { width: 390, height: 844 }, 330],
  ['desktop', { width: 1280, height: 800 }, 480],
] as const) {
  test.describe(label, () => {
    test.use({ viewport });

    for (const open of [true, false]) {
      for (const url of PAGES) {
        test(`${url}, sign-ups ${open ? 'open' : 'closed'}`, async ({
          page,
        }) => {
          await prepareGuestSession(page);
          await page.route('**/api/v1/auth/registration', (route) =>
            route.fulfill({ json: { open } }),
          );
          await page.route('**/api/v1/payments/plans', (route) =>
            route.fulfill({
              json: [
                {
                  ...PLAN,
                  id: 'a',
                  name: 'Verified',
                  features: ['verified_badge'],
                },
                {
                  ...PLAN,
                  id: 'b',
                  name: 'Edits Studio Pro',
                  features: ['studio_pro'],
                  addOn: true,
                },
              ],
            }),
          );
          await page.goto(url);
          await expect(page.locator('h1').first()).toBeVisible();
          if (url === '/pricing') {
            await expect(page.getByText('Verified').first()).toBeVisible();
          }
          expect(await wideBoxes(page, limit)).toEqual([]);
        });
      }
    }
  });
}
