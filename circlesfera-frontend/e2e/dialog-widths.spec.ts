import { expect, type Locator, type Page, test } from '@playwright/test';
import { FIXTURES, prepareComposerSession } from './helpers/composer';
import {
  prepareAuthenticatedSession,
  testPost,
  testProfile,
} from './helpers/session';

// Captures go to this folder when it is given.
const SHOTS = process.env.DIALOG_SHOTS;

/**
 * A window that asks something stops short of the edges of the screen, in the
 * middle, and what it holds stays inside it: on a phone as on a desktop.
 */
async function expectShortAndCentred(page: Page, dialog: Locator, max: number) {
  await expect(dialog).toBeVisible();
  // Its entry changes its size for a moment.
  await dialog.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );
  const measured = await dialog.evaluate((root) => {
    const { left, right, width } = root.getBoundingClientRect();
    return {
      width: Math.round(width),
      offCentre: Math.abs(left - (window.innerWidth - right)),
      outside: [...root.querySelectorAll('*')]
        .filter((element) => {
          const box = element.getBoundingClientRect();
          return (
            box.width > 0 && (box.left < left - 1 || box.right > right + 1)
          );
        })
        .map((element) => element.outerHTML.slice(0, 80)),
      // Words wider than their button, which still fit in the window.
      overflowing: [...root.querySelectorAll('button')]
        .filter((button) => button.scrollWidth > button.clientWidth + 1)
        .map((button) => button.textContent),
    };
  });
  expect(measured.width).toBeLessThanOrEqual(max);
  expect(measured.offCentre).toBeLessThanOrEqual(1);
  expect(measured.outside).toEqual([]);
  expect(measured.overflowing).toEqual([]);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
}

for (const [label, viewport, max] of [
  ['small phone', { width: 320, height: 640 }, 288],
  ['phone', { width: 390, height: 844 }, 330],
  ['desktop', { width: 1280, height: 800 }, 480],
] as const) {
  test.describe(label, () => {
    test.use({ viewport });

    test('the question before a story is lost', async ({ page }) => {
      await prepareComposerSession(page);
      await page.goto('/create?mode=story');
      await page
        .locator('input[type="file"]')
        .setInputFiles(FIXTURES.postImage);
      await expect(page.getByRole('button', { name: 'Texto' })).toBeVisible({
        timeout: 15_000,
      });
      await expect
        .poll(() => page.evaluate(() => window.history.state?.backGuard))
        .toBe(true);
      await page.getByRole('button', { name: 'Texto' }).click();
      await page.keyboard.type('Una tarde en la costa');
      await page.getByRole('button', { name: 'Listo' }).click();
      await page.goBack();
      await expectShortAndCentred(
        page,
        page.getByRole('dialog', { name: '¿Descartar esta historia?' }),
        max,
      );
    });

    test('the question before an account is closed', async ({ page }) => {
      await prepareAuthenticatedSession(page);
      await page.goto('/accounts/account');
      await page
        .getByRole('button', { name: /Desactivar|Eliminar/ })
        .last()
        .click();
      await expectShortAndCentred(page, page.getByRole('dialog'), max);
    });

    test('why a post is shown, with every reason and what to say no to', async ({
      page,
    }) => {
      await prepareComposerSession(page);
      await page.route('**/api/v1/posts/post-1', (route) =>
        route.fulfill({
          json: testPost({
            profileId: 'profile-ana',
            profile: {
              ...testProfile(),
              id: 'profile-ana',
              username: 'ana',
            },
          }),
        }),
      );
      await page.route('**/api/v1/posts/post-1/why', (route) =>
        route.fulfill({
          json: {
            reasons: [
              { code: 'close_friend', username: 'ana' },
              { code: 'similar_content' },
              { code: 'popular' },
              { code: 'new' },
            ],
          },
        }),
      );
      await page.goto('/p/post-1');
      await page.getByRole('button', { name: 'Más opciones' }).first().click();
      await page.getByText('¿Por qué veo esto?').click();
      const dialog = page.getByRole('dialog', { name: '¿Por qué veo esto?' });
      await expect(dialog.getByText('No me interesa')).toBeVisible();
      await expectShortAndCentred(page, dialog, max);
      // Its name and its close stay on the screen, and its end can be reached.
      const box = await dialog.boundingBox();
      expect(box?.y).toBeGreaterThanOrEqual(0);
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(
        viewport.height,
      );
      const undo = dialog.getByRole('link', { name: 'Preferencias de Feed' });
      await undo.scrollIntoViewIfNeeded();
      await expect(undo).toBeInViewport();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/why-${label}.png` });

      await dialog
        .getByRole('button', { name: 'Silenciar una palabra' })
        .click();
      await dialog.getByRole('textbox').fill('spoiler');
      await expectShortAndCentred(page, dialog, max);
    });

    test('the longest name in the list of followers', async ({ page }) => {
      const { user } = await prepareAuthenticatedSession(page);
      const follower = {
        ...testProfile({}, user),
        id: 'profile-long',
        username: 'mariadelosangelesgonzalezmmmmm',
        fullName: 'María de los Ángeles González de la Fuente y Montemayor',
      };
      await page.route(`**/api/v1/profiles/${user.username}`, (route) =>
        route.fulfill({
          json: {
            ...testProfile({}, user),
            _count: { posts: 0, followers: 1, following: 0 },
          },
        }),
      );
      await page.route('**/follow/followers**', (route) =>
        route.fulfill({ json: { data: [follower], nextCursor: null } }),
      );
      await page.goto(`/${user.username}`);
      await page.getByRole('button', { name: 'Seguidores' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText(follower.username)).toBeVisible();
      await expectShortAndCentred(page, dialog, max);
      const row = dialog.getByRole('button', { name: follower.username });
      const picture = await row.locator('> *').first().boundingBox();
      expect(picture?.width).toBeCloseTo(40, 0);
      expect(picture?.height).toBeCloseTo(40, 0);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${label}.png` });
    });
  });
}
