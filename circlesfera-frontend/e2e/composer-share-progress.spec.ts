import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import es from '../src/locales/es.json' with { type: 'json' };
import {
  FIXTURES,
  goToCaption,
  headerPrimaryAction,
  openComposer,
  prepareComposerSession,
  waitEditPreviewReady,
} from './helpers/composer';

const { edit, sharing } = es.createPost;

const photo = (index: number) => ({
  name: `photo-${index}.jpg`,
  mimeType: 'image/jpeg',
  buffer: readFileSync(FIXTURES.postImages[index % 3]),
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  test.describe(`${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });

    test('a post of several photos takes one more, and shows how its sharing goes', async ({
      page,
    }, info) => {
      await prepareComposerSession(page);
      let letGo: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        letGo = resolve;
      });
      await page.route('**/api/v1/uploads', async (route) => {
        await held;
        await route.fulfill({
          status: 201,
          json: { url: 'https://cdn.example.com/uploads/a.jpg', type: 'image' },
        });
      });
      await openComposer(page, 'post');
      await page
        .locator('input[type="file"]')
        .setInputFiles([0, 1, 2, 3].map(photo));
      await waitEditPreviewReady(page, '4:5');

      // Nothing lies over the button that adds, brought into view.
      const add = page.getByRole('button', { name: edit.add_more });
      const order = page.getByRole('button', { name: edit.order_button });
      await expect(order).toBeVisible();
      await add.scrollIntoViewIfNeeded();
      const [addBox, orderBox] = [
        await add.boundingBox(),
        await order.boundingBox(),
      ];
      if (!addBox || !orderBox) throw new Error('a button is not on screen');
      expect(addBox.x + addBox.width).toBeLessThanOrEqual(orderBox.x);
      await page.screenshot({ path: info.outputPath('strip.png') });

      const picking = page.waitForEvent('filechooser');
      await add.click();
      await (await picking).setFiles([photo(4)]);
      await expect(
        page.getByRole('button', {
          name: edit.media_item
            .replace('{{index}}', '5')
            .replace('{{total}}', '5'),
        }),
      ).toBeVisible();

      await goToCaption(page);
      await headerPrimaryAction(page).click();
      const progress = page.getByTestId('share-progress');
      await expect(progress).toBeVisible();
      await expect(progress.getByRole('status')).toHaveText(sharing.uploading);
      await expect(progress.getByText(sharing.hint)).toBeVisible();
      await page.screenshot({ path: info.outputPath('progress.png') });

      // The keyboard does not reach what is under it either.
      await expect(progress).toBeFocused();
      const composer = page.getByTestId('content-composer');
      for (let i = 0; i < 12; i += 1) {
        await page.keyboard.press('Tab');
        await expect(composer.locator(':focus')).toHaveCount(0);
      }

      letGo();
      await expect(progress).toHaveCount(0);
      await expect(page).toHaveURL(/\/$/);
    });
  });
}
