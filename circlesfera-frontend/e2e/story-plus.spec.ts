import { expect, type Page, test } from '@playwright/test';
import { prepareComposerSession } from './helpers/composer';

/**
 * What a plan adds to a story, in a real browser on a phone (390×844) with
 * the network stubbed: with Stories Plus the story is asked to last two days
 * and takes the plan's backgrounds and fonts; without it, it lasts a day and
 * those are shown closed.
 */
test.use({ viewport: { width: 390, height: 844 } });

async function openTextStory(page: Page, plus: boolean) {
  const stories: Record<string, unknown>[] = [];
  await prepareComposerSession(page);
  await page.route('**/api/v1/stories/plus', (route) =>
    route.fulfill({ json: { plus } }),
  );
  await page.route('**/api/v1/stories', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    stories.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { id: 'story-e2e' } });
  });
  await page.goto('/create?mode=story');
  await page.getByRole('button', { name: /Crear Historia de Texto/ }).click();
  return stories;
}

const share = (page: Page) =>
  page.getByRole('button', { name: 'Tu historia', exact: true }).click();

test('with Stories Plus a story lasts two days, on a background of the plan', async ({
  page,
}) => {
  const stories = await openTextStory(page, true);

  await page.getByRole('button', { name: 'Duración: 24 horas' }).click();
  await page.getByRole('button', { name: '48 horas', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Duración: 48 horas' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Fondo', exact: true }).click();
  const background = page
    .getByTestId('plus-backgrounds')
    .getByRole('button')
    .first();
  await background.click();
  await expect(background).toHaveAttribute('aria-pressed', 'true');
  await share(page);

  await expect.poll(() => stories.length, { timeout: 15_000 }).toBe(1);
  expect(stories[0]).toMatchObject({ mediaType: 'image', lastsHours: 48 });
});

test('without it a story lasts a day, and what comes with a plan is closed', async ({
  page,
}) => {
  const stories = await openTextStory(page, false);

  await page.getByRole('button', { name: 'Duración: 24 horas' }).click();
  await expect(
    page.getByRole('button', { name: '48 horas', exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByText(
      'Historias Plus viene con los planes Plus, Creator y Business.',
    ),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Fondo', exact: true }).click();
  const closed = page.getByTestId('plus-backgrounds').getByRole('button');
  await expect(closed).toHaveCount(8);
  for (const background of await closed.all()) {
    await expect(background).toBeDisabled();
  }
  await share(page);

  await expect.poll(() => stories.length, { timeout: 15_000 }).toBe(1);
  expect(stories[0]).not.toHaveProperty('lastsHours');
});
