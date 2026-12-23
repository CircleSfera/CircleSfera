import { expect, type Page, test } from '@playwright/test';
import { FIXTURES, prepareComposerSession } from './helpers/composer';

/**
 * Two tabs of the same browser: switching the Profile in one covers the other,
 * and what was half made there is still there once it is switched back.
 */
for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  test.describe(`${viewport.width} px`, () => {
    test.use({ viewport });

    /** Switches the Profile as the app does, with the server played. */
    const become = async (page: Page, id: string, username: string) => {
      await page.route('**/api/v1/profiles/switch/*', (route) =>
        route.fulfill({ status: 201, json: { message: 'ok' } }),
      );
      await page.route('**/api/v1/profiles/me', (route) =>
        route.fulfill({ status: 200, json: { ...me, id, username } }),
      );
      await page.evaluate(async (to) => {
        const path = '/src/stores/authStore.ts';
        const { useAuthStore } = await import(/* @vite-ignore */ path);
        await useAuthStore.getState().switchProfile(to);
      }, id);
      // As the app does after a switch.
      await page.goto('/frames');
    };
    let me: { id: string; username: string };

    test('a tab left behind is covered, and keeps what was half made', async ({
      context,
      page,
    }, info) => {
      await prepareComposerSession(page);
      await page.goto('/create?mode=story');
      await page
        .locator('input[type="file"]')
        .setInputFiles(FIXTURES.postImage);
      await page.getByRole('button', { name: 'Texto' }).click();
      await page.keyboard.type('Una tarde en la costa');
      await page.getByRole('button', { name: 'Listo' }).click();
      const story = page.getByTestId('story-element');
      await expect(story).toBeVisible();

      const other = await context.newPage();
      await prepareComposerSession(other);
      await other.goto('/frames');
      // The server has said whose the session is, so it says it no more.
      await expect
        .poll(() =>
          other.evaluate(async () => {
            const path = '/src/stores/authStore.ts';
            const { useAuthStore } = await import(/* @vite-ignore */ path);
            return useAuthStore.getState().isSessionChecked;
          }),
        )
        .toBe(true);
      me = await other.evaluate(
        () =>
          JSON.parse(localStorage.getItem('auth-storage') ?? '').state.profile,
      );
      await become(other, 'another-profile', 'luna.viajes');

      await page.bringToFront();
      const notice = page.getByRole('dialog', { name: /@luna\.viajes/ });
      await expect(notice).toBeVisible();
      await page.waitForTimeout(300);
      await page.screenshot({ path: info.outputPath('covered.png') });
      // Nothing under it can be reached.
      const hit = await page.evaluate(
        () =>
          !!document
            .elementFromPoint(innerWidth / 2, 20)
            ?.closest('[data-testid="story-element"], header, nav'),
      );
      expect(hit).toBe(false);
      // Nor by its shortcuts: deleting what is chosen, searching, closing.
      for (const key of ['Backspace', 'Delete', '/', 'Escape']) {
        await page.keyboard.press(key);
      }
      await expect(notice).toBeVisible();
      await expect(other.getByRole('dialog', { name: /@/ })).toHaveCount(0);

      await become(other, me.id, me.username);
      await expect(notice).toHaveCount(0);
      await expect(story).toHaveText('Una tarde en la costa');

      await become(other, 'another-profile', 'luna.viajes');
      page.on('dialog', (dialog) => void dialog.accept());
      await notice
        .getByRole('button', { name: 'Continuar como @luna.viajes' })
        .click();
      await expect(page).toHaveURL(/:\d+\/$/);
    });
  });
}
