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
  '/newsletter/unsubscribe?token=abc',
  '/waitlist/leave?token=abc',
  '/waitlist/leave',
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

/** Between a phone and a desktop, the page cuts what does not fit in it. */
for (const [url, width] of [
  ['/', 390],
  ['/', 640],
  ['/', 768],
  ['/', 1024],
  ['/features', 640],
  ['/features', 768],
  ['/features/feed', 390],
  ['/features/feed', 768],
] as const) {
  test(`the phones and their pause button fit in ${url} at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1024 });
    await prepareGuestSession(page);
    await page.goto(url);
    const pause = page.getByRole('button', {
      name: /^(Pausar las animaciones|Pause the animations)$/,
    });
    await expect(pause).toBeVisible();
    await pause.scrollIntoViewIfNeeded();
    const outside = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '.landing-phone, .motion-reduce\\:hidden button',
        ),
      ]
        .map((element) => ({
          box: element.getBoundingClientRect(),
          // In a row passed with the finger, the next ones wait past the edge.
          waits: element.closest('.snap-x') !== null,
        }))
        .filter(
          ({ box, waits }) =>
            (box.left < -1 || box.right > window.innerWidth + 1) &&
            !(waits && (box.right <= 1 || box.left >= window.innerWidth - 1)),
        )
        .map(({ box }) => [Math.round(box.left), Math.round(box.right)]),
    );
    expect(outside).toEqual([]);
  });
}

/** Why a post is shown is told inside that post, over its picture. */
for (const [label, viewport] of [
  ['phone', { width: 390, height: 844 }],
  ['desktop', { width: 1280, height: 800 }],
] as const) {
  for (const locale of ['es', 'en']) {
    test(`the answer stays inside its post on a ${label}, in ${locale}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await prepareGuestSession(page);
      await page.addInitScript(
        (code) => localStorage.setItem('i18nextLng', code),
        locale,
      );
      await page.goto('/');
      const why = page.locator('[data-m=why]');
      const posts = why.locator('button[aria-pressed]');
      await expect(posts).toHaveCount(3);
      // The phone is drawn when one comes near it.
      await why.scrollIntoViewIfNeeded();
      await expect(why.locator('.landing-phone ol > li')).toHaveCount(3);
      for (const post of [0, 1, 2]) {
        await posts.nth(post).click();
        // How far it is outside of each side of the picture.
        await expect
          .poll(() =>
            page.evaluate((index) => {
              const inside = document
                .querySelector('[data-m=answer]')
                ?.getBoundingClientRect();
              const around = document
                .querySelectorAll('[data-m=why] .landing-phone ol > li')
                [index].querySelector('img.object-cover.aspect-4\\/5')
                ?.getBoundingClientRect();
              return inside && around
                ? Math.max(
                    around.left - inside.left,
                    around.top - inside.top,
                    inside.right - around.right,
                    inside.bottom - around.bottom,
                  )
                : null;
            }, post),
          )
          .toBeLessThanOrEqual(0);
        // And no piece of the next post shows under it.
        await expect
          .poll(() =>
            why
              .locator('.landing-phone')
              .locator('ol > li')
              .evaluateAll((all) =>
                all.flatMap((one, index) =>
                  one.checkVisibility({ visibilityProperty: true })
                    ? [index]
                    : [],
                ),
              ),
          )
          .toEqual([post]);
      }
    });
  }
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
                  name: 'Plus',
                  features: ['verified_badge'],
                },
                {
                  ...PLAN,
                  id: 'c',
                  name: 'Creator',
                  features: ['verified_badge', 'studio_pro'],
                  forAccountType: 'CREATOR',
                },
                {
                  ...PLAN,
                  id: 'd',
                  name: 'Business',
                  features: ['verified_badge', 'studio_pro', 'team_access'],
                  forAccountType: 'BUSINESS',
                },
                // Shown for as long as an add-on is on sale.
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
            await expect(page.getByText('Plus', { exact: true })).toBeVisible();
          }
          expect(await wideBoxes(page, limit)).toEqual([]);
        });
      }
    }
  });
}
