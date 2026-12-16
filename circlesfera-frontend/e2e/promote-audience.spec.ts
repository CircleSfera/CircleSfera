import { expect, type Page, test } from '@playwright/test';
import { emptyPage, prepareAuthenticatedSession } from './helpers/session';

// Before a promotion is bought, the dialog shows a range of the people it can
// be shown to and the exact most times: on a phone and on desktop, the range
// stays on one line and nothing in the dialog overflows sideways.
const SHOTS = process.env.PROMOTE_SHOTS;

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

const post = {
  id: 'post-1',
  caption: 'Atardecer en la playa',
  type: 'POST',
  views: 10,
  performanceScore: 1,
  createdAt: new Date().toISOString(),
  media: [],
  _count: { likes: 4, comments: 2, bookmarks: 0 },
};

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['desktop', { width: 1280, height: 800 }],
] as const) {
  test(`the range of people to reach on a ${name}`, async ({ page }) => {
    await page.setViewportSize(size);
    await prepareAuthenticatedSession(page, { accountType: 'CREATOR' });
    await page.route(/api\/v1\/creator\/promotions(\?.*)?$/, (route) =>
      route.fulfill({ status: 200, json: emptyPage }),
    );
    await page.route('**/api/v1/creator/promotions/on-sale', (route) =>
      route.fulfill({ status: 200, json: { onSale: true } }),
    );
    await page.route(/api\/v1\/creator\/posts(\?.*)?$/, (route) =>
      route.fulfill({
        status: 200,
        json: { data: [post], meta: { total: 1, page: 1, limit: 20 } },
      }),
    );
    // The widest figures a range has: six digits at each end.
    await page.route(/api\/v1\/creator\/promotions\/audience/, (route) =>
      route.fulfill({
        status: 200,
        json: {
          peopleRange: { from: 120000, to: 150000 },
          people: 150000,
          maxShows: 3500,
        },
      }),
    );

    await page.goto('/creator/ads');
    await page
      .getByRole('button', { name: 'Crear mi primera campaña' })
      .click();
    await page.getByRole('button', { name: /Atardecer en la playa/ }).click();

    const dialog = page.getByRole('dialog');
    const range = dialog.getByText('120.000–150.000 personas');
    await expect(range).toBeVisible();
    await expect(dialog.getByText('3500 veces')).toBeVisible();
    await expect(dialog.getByText(/^Es una estimación/)).toBeVisible();
    // Entry animation.
    await page.waitForTimeout(400);

    const lines = await range.evaluate((el) => {
      const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight);
      return Math.round(el.getBoundingClientRect().height / lineHeight);
    });
    expect(lines).toBe(1);

    // Nothing in the dialog reaches past its sides, clipped or not.
    const overflowing = await dialog.evaluate((root) => {
      const { left, right } = root.getBoundingClientRect();
      return [...root.querySelectorAll('*')]
        .filter((el) => {
          const box = el.getBoundingClientRect();
          return (
            box.width > 0 && (box.left < left - 1 || box.right > right + 1)
          );
        })
        .map((el) => `${el.tagName} ${el.className}`.slice(0, 80));
    });
    expect(overflowing).toEqual([]);
    const box = await dialog.boundingBox();
    expect(box?.width).toBeLessThanOrEqual(size.width);
    await shot(page, `${name}-promote-range`);
    await dialog.getByText(/^Es una estimación/).scrollIntoViewIfNeeded();
    await shot(page, `${name}-promote-hint`);
  });
}
