import { expect, type Page, test } from '@playwright/test';
import { FIXTURES, prepareComposerSession } from './helpers/composer';

/**
 * Leaving a story half made, in a real browser with the network stubbed: back,
 * a link and closing the page ask first when something is lost, as the X of
 * the editor does.
 */
test.use({ viewport: { width: 1280, height: 800 } });

/** Chooses a photo on the camera, and waits for the editor to hear back. */
async function choosePhoto(page: Page) {
  await page.locator('input[type="file"]').setInputFiles(FIXTURES.postImage);
  await expect(page.getByRole('button', { name: 'Texto' })).toBeVisible({
    timeout: 15_000,
  });
  await expect
    .poll(() => page.evaluate(() => window.history.state?.backGuard))
    .toBe(true);
}

/** The editor of a story opened on a photo, from another screen. */
async function openStory(page: Page) {
  await prepareComposerSession(page);
  await page.goto('/frames');
  await page.goto('/create?mode=story');
  await choosePhoto(page);
}

async function write(page: Page, text: string) {
  await page.getByRole('button', { name: 'Texto' }).click();
  await page.keyboard.type(text);
  await page.getByRole('button', { name: 'Listo' }).click();
  await expect(page.getByTestId('story-element')).toHaveText(text);
}

const question = (page: Page) =>
  page.getByRole('dialog', { name: '¿Descartar esta historia?' });
const explore = (page: Page) =>
  page
    .getByRole('navigation', { name: 'Navegación principal' })
    .getByRole('link', { name: 'Buscar' });

test('back and a link ask before a story is lost, and go on once told to', async ({
  page,
}) => {
  await openStory(page);
  await write(page, 'Una tarde en la costa');

  await page.goBack();
  await question(page).getByRole('button', { name: 'Cancelar' }).click();
  await explore(page).click();
  // Back again answers the question, and the story is still there.
  await expect(question(page)).toBeVisible();
  await page.goBack();
  await expect(question(page)).toHaveCount(0);
  await expect(page.getByTestId('story-element')).toBeVisible();

  await explore(page).click();
  await question(page).getByRole('button', { name: 'Descartar' }).click();
  await expect(page).toHaveURL(/\/explore$/);
  // One back is the composer, and another where it was opened from.
  await page.goBack();
  await expect(page).toHaveURL(/\/create\?mode=story$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/frames$/);
});

// A browser goes past an entry that added another with no tap on it: back
// must leave the history as long as it was, and the guard the same one.
test('one back after another adds nothing to the history', async ({ page }) => {
  await openStory(page);
  await write(page, 'Una tarde en la costa');
  await page.evaluate(() => {
    const push = window.history.pushState.bind(window.history);
    window.history.pushState = (...args) => {
      document.body.dataset.pushed = 'true';
      push(...args);
    };
  });

  await page.goBack();
  await expect(question(page)).toBeVisible();
  await page.goBack();
  await expect(question(page)).toHaveCount(0);
  await expect(page.getByTestId('story-element')).toBeVisible();
  await expect(page.locator('body')).not.toHaveAttribute('data-pushed');
});

test('a story with nothing added is left with no question', async ({
  page,
}) => {
  await openStory(page);
  // Back closes the editor, to the camera, as its X does.
  await page.goBack();
  await expect(page.getByTestId('story-capture')).toBeVisible();

  await choosePhoto(page);
  await explore(page).click();
  await expect(page).toHaveURL(/\/explore$/);
});

test('a story that is shared leaves with no question, and no step behind it', async ({
  page,
}) => {
  await openStory(page);
  await write(page, 'Una tarde en la costa');
  await page.getByRole('button', { name: 'Tu historia', exact: true }).click();
  await expect(page).toHaveURL(/:\d+\/$/);

  await page.goBack();
  await expect(page).toHaveURL(/\/create\?mode=story$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/frames$/);
});

test('loading the page again asks, and the first back after it leaves', async ({
  page,
}) => {
  await openStory(page);
  await write(page, 'Una tarde en la costa');
  const asked = page.waitForEvent('dialog');
  const reloaded = page.reload();
  const dialog = await asked;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.accept();
  await reloaded;
  await expect(page.getByTestId('story-capture')).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/frames$/);
});
