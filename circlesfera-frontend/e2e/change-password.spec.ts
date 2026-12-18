import { expect, type Page, test } from '@playwright/test';
import es from '../src/locales/es.json' with { type: 'json' };
import { renewalStorageKey } from '../src/services/sessionFreshness';
import { undersizedControls } from './helpers/control-sizes';
import { prepareAuthenticatedSession } from './helpers/session';

/**
 * Changing the password from the security settings, on a phone and on
 * desktop: the fields and buttons are at size, a wrong current password is
 * said next to its field without ending the session, and a change says the
 * other sessions were signed out and reads the list of sessions again.
 */
const text = es.settings.security.password;
const OLD = 'the old password';
const NEW = 'a brand new password';

// Captures of each step go to this folder when it is given.
const SHOTS = process.env.CHANGE_PASSWORD_SHOTS;

async function prepare(page: Page) {
  await prepareAuthenticatedSession(page);
  const now = new Date().toISOString();
  const sessions = { reads: 0 };
  await page.route('**/api/v1/auth/sessions**', (route) => {
    sessions.reads += 1;
    return route.fulfill({
      status: 200,
      json: [
        {
          id: 'session-1',
          userAgent: 'Safari',
          createdAt: now,
          expiresAt: now,
          isCurrent: true,
        },
      ],
    });
  });
  // A session renewed a moment ago: the app keeps it fresh by itself only
  // later, so any renewal counted here comes from the form's own requests.
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, String(Date.now()));
  }, renewalStorageKey('/auth/refresh'));
  const renewals = { count: 0 };
  await page.route('**/auth/refresh', (route) => {
    renewals.count += 1;
    return route.fulfill({ status: 200, json: {} });
  });
  return { sessions, renewals };
}

async function openForm(page: Page) {
  await page.goto('/accounts/security');
  await page.getByRole('button', { name: text.open }).click();
  await expect(page.getByLabel(text.current, { exact: true })).toBeVisible();
}

async function fill(page: Page) {
  await page.getByLabel(text.current, { exact: true }).fill(OLD);
  await page.getByLabel(text.new, { exact: true }).fill(NEW);
  await page.getByLabel(text.confirm, { exact: true }).fill(NEW);
}

async function capture(page: Page, name: string) {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

for (const [label, viewport] of [
  ['phone', { width: 390, height: 844 }],
  ['desktop', { width: 1280, height: 800 }],
] as const) {
  test.describe(`on ${label}`, () => {
    test.use({ viewport });

    test('the form keeps its fields and buttons at size', async ({ page }) => {
      await prepare(page);
      await page.goto('/accounts/security');
      const open = page.getByRole('button', { name: text.open });
      await expect(open).toBeVisible();
      await capture(page, `${label}-1-closed`);
      await open.click();
      await page.getByLabel(text.new, { exact: true }).fill('short');
      await page.getByLabel(text.confirm, { exact: true }).click();
      await expect(page.getByText(text.too_short)).toBeVisible();

      const form = page.locator('form').filter({
        has: page.getByLabel(text.current, { exact: true }),
      });
      await form.scrollIntoViewIfNeeded();
      for (const input of await form.locator('input:visible').all()) {
        const box = await input.boundingBox();
        expect(box?.height).toBeGreaterThanOrEqual(48);
        expect(box?.height).toBeLessThanOrEqual(52);
      }
      for (const button of await form.getByRole('button').all()) {
        const box = await button.boundingBox();
        expect(box?.height).toBeGreaterThanOrEqual(44);
        expect(box?.height).toBeLessThanOrEqual(48);
      }
      await expect(
        page.getByRole('button', { name: text.submit }),
      ).toBeDisabled();
      expect(await undersizedControls(page)).toEqual([]);
      await capture(page, `${label}-2-form`);
    });

    test('a wrong current password is said next to it and the session stays', async ({
      page,
    }) => {
      const { renewals } = await prepare(page);
      await page.route('**/api/v1/auth/change-password', (route) =>
        route.fulfill({
          status: 401,
          json: {
            statusCode: 401,
            errorCode: 'CURRENT_PASSWORD_INCORRECT',
            message: 'Current password is incorrect',
          },
        }),
      );
      await openForm(page);
      await fill(page);
      await page.getByRole('button', { name: text.submit }).click();

      await expect(
        page.getByText(es.errors.codes.CURRENT_PASSWORD_INCORRECT),
      ).toBeVisible();
      await expect(page).toHaveURL(/\/accounts\/security$/);
      expect(renewals.count).toBe(0);
      await capture(page, `${label}-3-wrong-password`);
    });

    test('an account that must reset by email first is offered the reset', async ({
      page,
    }) => {
      await prepare(page);
      await page.route('**/api/v1/auth/change-password', (route) =>
        route.fulfill({
          status: 409,
          json: { statusCode: 409, errorCode: 'PASSWORD_RESET_REQUIRED' },
        }),
      );
      await openForm(page);
      await fill(page);
      await page.getByRole('button', { name: text.submit }).click();

      const alert = page.getByRole('alert').filter({
        hasText: text.reset_required,
      });
      await expect(alert).toBeVisible();
      const reset = alert.getByRole('link', { name: text.reset_action });
      await expect(reset).toHaveAttribute('href', '/forgot-password');
      const box = await reset.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      await capture(page, `${label}-5-reset-required`);
    });

    test('a change says the other sessions were signed out and reads them again', async ({
      page,
    }) => {
      const { sessions } = await prepare(page);
      const sent: unknown[] = [];
      await page.route('**/api/v1/auth/change-password', (route) => {
        sent.push(route.request().postDataJSON());
        return route.fulfill({
          status: 200,
          json: { message: 'Password changed' },
        });
      });
      await openForm(page);
      const readsBefore = sessions.reads;
      await fill(page);
      await page.getByRole('button', { name: text.submit }).click();

      await expect(
        page.getByRole('status').filter({ hasText: text.success }),
      ).toBeVisible();
      expect(sent).toEqual([{ currentPassword: OLD, newPassword: NEW }]);
      await expect.poll(() => sessions.reads).toBeGreaterThan(readsBefore);
      await expect(page).toHaveURL(/\/accounts\/security$/);
      await capture(page, `${label}-4-changed`);
    });
  });
}
