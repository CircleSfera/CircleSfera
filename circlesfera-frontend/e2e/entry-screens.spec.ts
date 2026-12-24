import { expect, type Page, test } from '@playwright/test';
import { undersizedControls } from './helpers/control-sizes';
import { prepareGuestSession } from './helpers/session';

/**
 * The screens someone sees before signing in: sign-in, sign-up, password
 * recovery, email verification, the public landing and its pages. On a phone and on
 * desktop, text is at least 12 px and every control is at size.
 */
async function expectInOrder(page: Page) {
  // Entry animations.
  await page.waitForTimeout(900);
  expect(await undersizedControls(page)).toEqual([]);

  const text = await page.evaluate(() => {
    const found = new Set<string>();
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    while (walker.nextNode()) {
      const content = walker.currentNode.textContent?.trim();
      const parent = walker.currentNode.parentElement;
      if (!content || !parent) continue;
      if (['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(parent.tagName)) continue;
      // A phone drawn to scale is a picture of the app, not text of the page.
      if (parent.closest('.landing-phone[aria-hidden]')) continue;
      const box = parent.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) continue;
      const size = Number.parseFloat(getComputedStyle(parent).fontSize);
      if (size < 12) found.add(`${size}px "${content.slice(0, 20)}"`);
    }
    return [...found];
  });
  expect(text).toEqual([]);

  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);

  // The page's own background is the flat base colour, with no wash, glow,
  // noise or vignette over it.
  const background = await page.evaluate(() => {
    const html = getComputedStyle(document.documentElement);
    return {
      color: html.backgroundColor,
      images: [
        html.backgroundImage,
        getComputedStyle(document.body).backgroundImage,
        getComputedStyle(document.body, '::before').backgroundImage,
        getComputedStyle(document.body, '::after').backgroundImage,
      ],
    };
  });
  expect(background).toEqual({
    color: 'rgb(3, 3, 3)',
    images: ['none', 'none', 'none', 'none'],
  });
}

for (const [label, viewport] of [
  ['on a phone', { width: 390, height: 844 }],
  ['on desktop', { width: 1440, height: 900 }],
] as const) {
  test.describe(label, () => {
    test.use({ viewport });

    for (const [name, url] of [
      ['sign-in', '/accounts/login'],
      ['sign-up', '/accounts/signup'],
      ['forgot password', '/forgot-password'],
      ['reset password', '/reset-password?token=abc'],
      ['verify email', '/verify-email?token=abc'],
      ['landing', '/'],
      ['features', '/features'],
      ['feature detail', '/features/feed'],
      ['principles', '/principles'],
      ['help centre', '/help'],
      ['support', '/support'],
      ['pricing', '/pricing'],
      ['terms', '/terms'],
      ['privacy', '/privacy'],
      ['guidelines', '/guidelines'],
      ['advertising terms', '/advertising-terms'],
    ] as const) {
      test(name, async ({ page }) => {
        await prepareGuestSession(page);
        await page.goto(url);
        await expectInOrder(page);
      });
    }

    test('landing while no account can be created', async ({ page }) => {
      await prepareGuestSession(page);
      await page.route('**/api/v1/auth/registration', (route) =>
        route.fulfill({ json: { open: false } }),
      );
      // The old address of the Waitlist, and the sign-up, lead to it.
      await page.goto('/waitlist');
      await expect(page).toHaveURL('/');
      await page.goto('/accounts/signup');
      await expect(page).toHaveURL('/');
      await expect(
        page.getByRole('heading', { name: 'Únete a la Waitlist' }),
      ).toBeVisible();
      await expectInOrder(page);

      // The button of any other page leads to the form at the top.
      const email = page.getByRole('textbox', { name: 'Tu email' }).first();
      await page.goto('/principles');
      await page
        .getByRole('link', { name: 'Únete a la Waitlist' })
        .last()
        .click();
      await expect(page).toHaveURL('/');
      await expect(email).toBeInViewport();
    });
  });
}
