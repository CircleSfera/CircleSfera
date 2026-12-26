import { expect, test } from '@playwright/test';
import { prepareAuthenticatedSession, testProfile } from './helpers/session';

/**
 * The notice that the legal texts change, on a phone: its three links stay in
 * one row, in both languages, and it does not cover the bottom bar.
 */
test.use({ viewport: { width: 390, height: 844 } });

for (const lang of ['es', 'en']) {
  test(`the links of the notice of the legal texts fit in a row (${lang})`, async ({
    page,
  }) => {
    test.setTimeout(70_000);
    await prepareAuthenticatedSession(page);
    await page.addInitScript(
      (language) => localStorage.setItem('i18nextLng', language),
      lang,
    );
    const me = testProfile() as { user: Record<string, unknown> };
    me.user.legalNoticeSeen = null;
    me.user.legalNoticeSeenVersion = null;
    await page.route('**/api/v1/profiles/me', (route) =>
      route.fulfill({ status: 200, json: me }),
    );
    await page.goto('/');

    const notice = page.locator('[aria-labelledby="legal-notice-title"]');
    await expect(notice).toBeVisible({ timeout: 50_000 });
    const links = notice.getByRole('link');
    await expect(links).toHaveCount(3);
    const tops = await links.evaluateAll((all) =>
      all.map((link) => Math.round(link.getBoundingClientRect().top)),
    );
    expect(new Set(tops).size).toBe(1);

    const box = await notice.boundingBox();
    const bar = await page.getByRole('navigation').last().boundingBox();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(bar?.y ?? 0);
  });
}

test('the notice waits while a plan is being chosen, and comes on the next screen', async ({
  page,
}) => {
  test.setTimeout(70_000);
  await prepareAuthenticatedSession(page);
  const me = testProfile() as { user: Record<string, unknown> };
  me.user.legalNoticeSeen = null;
  me.user.legalNoticeSeenVersion = null;
  await page.route('**/api/v1/profiles/me', (route) =>
    route.fulfill({ status: 200, json: me }),
  );
  const notice = page.locator('[aria-labelledby="legal-notice-title"]');

  const profile = page.waitForResponse('**/api/v1/profiles/me');
  await page.goto('/pricing');
  await profile;
  await expect(page.getByRole('heading').first()).toBeVisible({
    timeout: 50_000,
  });
  await expect(notice).toHaveCount(0);

  await page.goto('/');
  await expect(notice).toBeVisible({ timeout: 20_000 });
});
