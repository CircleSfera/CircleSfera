import { expect, test } from '@playwright/test';
import { noticeBox, spaceAbove } from './helpers/notices';
import { prepareAuthenticatedSession } from './helpers/session';

/**
 * A short notice stands at the bottom centre: above the navigation bar on a
 * phone, and centred on the content, beside the sidebar, on a computer.
 */
for (const [width, height] of [
  [390, 844],
  [1280, 800],
]) {
  test(`a notice stands at the bottom (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await prepareAuthenticatedSession(page);
    await page.route(/api\/v1\/users\/me\/settings$/, (route) =>
      route.request().method() === 'PUT'
        ? route.fulfill({ status: 500, json: { message: 'no' } })
        : route.fulfill({
            json: {
              mentionsFrom: 'EVERYONE',
              tagsFrom: 'EVERYONE',
              manualTagApproval: false,
              messageRequests: true,
            },
          }),
    );
    await page.goto('/accounts/privacy');
    await page
      .getByRole('combobox', { name: 'Quién puede mencionarte' })
      .selectOption('FOLLOWING');

    const notice = await noticeBox(page);
    const middle = notice.x + notice.width / 2;
    if (width < 768) {
      const bar = page.getByRole('navigation', { name: 'Navegación móvil' });
      const space = await spaceAbove(page, bar);
      expect(space).toBeGreaterThanOrEqual(8);
      expect(space).toBeLessThanOrEqual(24);
      expect(Math.abs(middle - width / 2)).toBeLessThanOrEqual(1);
    } else {
      expect(Math.round(height - notice.y - notice.height)).toBe(24);
      const side = await page.locator('.sidebar-root').boundingBox();
      if (!side) throw new Error('no sidebar on screen');
      const content = (side.x + side.width + width) / 2;
      expect(Math.abs(middle - content)).toBeLessThanOrEqual(1);
    }
  });
}
