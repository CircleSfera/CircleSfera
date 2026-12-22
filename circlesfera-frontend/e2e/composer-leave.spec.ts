import { expect, test } from '@playwright/test';
import {
  FIXTURES,
  goToCaption,
  openComposer,
  prepareComposerSession,
  uploadFixture,
  waitEditPreviewReady,
} from './helpers/composer';

/**
 * Leaving a post half made, in a real browser with the network stubbed: back
 * goes a step at a time, as the bar of the composer does, and what was written
 * is not lost without asking.
 */
test.use({ viewport: { width: 1280, height: 800 } });

test('a post with something written goes back a step at a time and asks before it is left', async ({
  page,
}) => {
  await prepareComposerSession(page);
  await page.goto('/frames');
  await openComposer(page, 'post');
  await uploadFixture(page, FIXTURES.postImage);
  await waitEditPreviewReady(page, '4:5');
  const explore = page
    .getByRole('navigation', { name: 'Navegación principal' })
    .getByRole('link', { name: 'Buscar' });
  const question = page.getByRole('dialog', {
    name: '¿Descartar publicación?',
  });

  await goToCaption(page);
  const caption = page.getByRole('textbox').first();
  await caption.fill('Una tarde en la costa');
  await explore.click();
  await question.getByRole('button', { name: 'Cancelar' }).click();
  await expect(caption).toHaveText('Una tarde en la costa');

  await page.goBack();
  await waitEditPreviewReady(page, '4:5');
  await expect(question).toHaveCount(0);
  await goToCaption(page);
  await expect(caption).toHaveText('Una tarde en la costa');

  // To the edit step, to the gallery, and only then out, asking.
  await page.goBack();
  await waitEditPreviewReady(page, '4:5');
  await page.goBack();
  await expect(
    page.getByRole('toolbar', { name: /Editar Medio/i }),
  ).toHaveCount(0);
  await page.goBack();
  await question.getByRole('button', { name: 'Descartar' }).click();
  await expect(page).toHaveURL(/\/frames$/);
});

test('a post with only its photo chosen is left with no question', async ({
  page,
}) => {
  await prepareComposerSession(page);
  await openComposer(page, 'post');
  await uploadFixture(page, FIXTURES.postImage);
  await waitEditPreviewReady(page, '4:5');
  await page
    .getByRole('navigation', { name: 'Navegación principal' })
    .getByRole('link', { name: 'Buscar' })
    .click();
  await expect(page).toHaveURL(/\/explore$/);
});
