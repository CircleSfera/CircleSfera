import { expect, type Page, test } from '@playwright/test';
import {
  createScenarioUser,
  prepareAuthenticatedSession,
  prepareGuestSession,
  testProfile,
} from './helpers/session';

/**
 * Every action and every box of one line is 48 px tall, wherever it stands,
 * and no action runs from one edge of a phone to the other.
 */
async function outOfSize(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        'button.rounded-xl.font-semibold.transition-all, input, select',
      ),
    ].flatMap((control) => {
      const { width, height } = control.getBoundingClientRect();
      const type = control.getAttribute('type') ?? '';
      if (width < 2 || /checkbox|radio|range|file|color/.test(type)) return [];
      const name = control.textContent?.trim() || control.id || type;
      const isAction = control.tagName === 'BUTTON';
      // A round one with only an icon.
      if (isAction && Math.round(width) === 44) return [];
      if (Math.round(height) !== 48) {
        return [`${name}: ${Math.round(height)} px tall`];
      }
      const words = document.createRange();
      words.selectNodeContents(control);
      const spare = width - words.getBoundingClientRect().width;
      return isAction && width > 240 && spare > 110
        ? [`${name}: ${Math.round(width)} px wide`]
        : [];
    }),
  );
}

async function staff(page: Page) {
  await page.route('**/api/v1/**', (route) => {
    const url = route.request().url();
    if (url.includes('admin-auth/me')) {
      return route.fulfill({
        json: {
          id: 'staff-1',
          email: 'staff@example.com',
          displayName: 'Staff',
          totpEnabled: true,
          ownPassword: true,
          passkeyCount: 1,
          roles: ['SUPER_ADMIN'],
          permissions: ['admins.manage'],
        },
      });
    }
    if (url.includes('trust/queue')) {
      return route.fulfill({
        json: { counts: { reports: 0, appeals: 0, tickets: 0 }, items: [] },
      });
    }
    return route.fulfill({
      json: { data: [], meta: { total: 0, page: 1, limit: 20, totalPages: 1 } },
    });
  });
}

for (const [label, viewport] of [
  ['on a phone', { width: 390, height: 844 }],
  ['on desktop', { width: 1280, height: 800 }],
] as const) {
  test.describe(label, () => {
    test.use({ viewport });

    for (const [site, section] of [
      ['admin', 'users'],
      ['admin', 'reports'],
      ['admin', 'firewall'],
      ['backoffice', 'support'],
      ['backoffice', 'newsletter'],
    ] as const) {
      test(`staff, ${section}`, async ({ page }) => {
        await staff(page);
        await page.goto(`http://${site}.localhost:5173/${section}`);
        await expect(page.locator('input, select').first()).toBeVisible();
        expect(await outOfSize(page)).toEqual([]);
      });
    }

    for (const url of [
      '/accounts/profile',
      '/accounts/security',
      '/accounts/billing',
      '/messages',
    ]) {
      test(`settings, ${url}`, async ({ page }) => {
        await prepareAuthenticatedSession(page);
        await page.goto(url);
        await expect(page.locator('main')).toBeVisible();
        await page.waitForTimeout(600);
        expect(await outOfSize(page)).toEqual([]);
      });
    }
  });
}

/** What an empty list says takes the width of its words, in the middle. */
for (const [label, viewport] of [
  ['on a phone', { width: 390, height: 844 }],
  ['on desktop', { width: 1280, height: 800 }],
] as const) {
  test(`an empty list is as wide as its words, ${label}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await staff(page);
    await page.goto('http://admin.localhost:5173/reports');
    const main = page.locator('#admin-content');
    const card = main.locator('.w-fit.mx-auto.rounded-xl').first();
    await expect(card).toBeVisible();
    const [outer, inner] = [await main.boundingBox(), await card.boundingBox()];
    if (!outer || !inner) throw new Error('not drawn');
    expect(inner.width).toBeLessThan(340);
    const left = inner.x - outer.x;
    const right = outer.x + outer.width - (inner.x + inner.width);
    expect(Math.abs(left - right)).toBeLessThan(2);
  });
}

test('the public pages are written in the typeface of the brand', async ({
  page,
}) => {
  await prepareGuestSession(page);
  await page.goto('/pricing');
  const title = page.getByRole('heading', { level: 1 });
  await expect(title).toBeVisible();
  expect(
    await title.evaluate((node) => getComputedStyle(node).fontFamily),
  ).toMatch(/^"?Inter/);
});

test.describe('on a phone, two actions side by side', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('Follow and Message are as wide as each other', async ({ page }) => {
    await prepareAuthenticatedSession(page);
    const host = createScenarioUser({
      scenario: 'pair',
      username: 'ana.costa',
    });
    await page.route('**/api/v1/profiles/ana.costa', (route) =>
      route.fulfill({ json: testProfile({ id: 'pair-1' }, host) }),
    );
    await page.goto('/ana.costa');
    const boxes = [];
    for (const name of ['Seguir', 'Mensaje']) {
      const button = page.getByRole('button', { name, exact: true }).last();
      await expect(button).toBeVisible();
      const box = await button.boundingBox();
      if (!box) throw new Error('not drawn');
      boxes.push(box);
    }
    expect(Math.abs(boxes[0].width - boxes[1].width)).toBeLessThan(1);
    expect(boxes.map((box) => Math.round(box.height))).toEqual([48, 48]);
  });

  test('the public pages do not stretch their main action', async ({
    page,
  }) => {
    await prepareGuestSession(page);
    await page.goto('/explore');
    // The one under the title: it shows once it is known whether an account
    // can be created, and the link of the footer is there before it.
    const action = page
      .locator('main header')
      .filter({ has: page.locator('h1') })
      .getByRole('link', { name: 'Crear cuenta' });
    await expect(action).toBeVisible();
    const box = await action.boundingBox();
    expect(box?.width).toBeLessThan(240);
    expect(Math.round(box?.height ?? 0)).toBe(48);
  });
});
