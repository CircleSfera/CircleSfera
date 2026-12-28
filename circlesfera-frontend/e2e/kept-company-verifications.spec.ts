import { expect, type Page, test } from '@playwright/test';

/**
 * The approved company verifications kept as proof, in the Backoffice: found
 * by name, opened only with a reason, in boxes as wide as what they hold.
 */
const KEPT = [
  {
    id: 'app-1',
    status: 'APPROVED',
    kind: 'COMPANY',
    legalName: 'Panadería La Espiga de Ruzafa y Asociados SL',
    country: 'ES',
    domain: 'laespigaderuzafa.example',
    decidedAt: '2026-11-14T10:00:00Z',
    endedAt: null,
    deletedFrom: null,
    username: 'laespiga',
    documents: [
      { id: 'd1', fileName: 'tarjeta-identificacion-fiscal-definitiva.pdf' },
      { id: 'd2', fileName: 'cif.pdf' },
    ],
  },
  {
    id: 'app-2',
    status: 'REPLACED',
    kind: 'SOLE_TRADER',
    legalName: 'La Espiga Norte',
    country: 'ES',
    domain: null,
    decidedAt: '2026-10-02T10:00:00Z',
    endedAt: '2026-12-01T10:00:00Z',
    deletedFrom: '2027-12-01T10:00:00Z',
    username: null,
    documents: [],
  },
];

async function staff(page: Page, opened: unknown[]) {
  await page.route('**/api/v1/**', (route) => {
    const request = route.request();
    const url = request.url();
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
          permissions: ['company_verification'],
        },
      });
    }
    if (url.includes('kept/search')) {
      return route.fulfill({ json: { items: KEPT, more: false } });
    }
    if (url.endsWith('/number')) {
      opened.push(request.postDataJSON());
      return route.fulfill({
        json: { taxId: 'B12345674', registrationNumber: null },
      });
    }
    if (url.includes('trust/queue')) {
      return route.fulfill({
        json: { counts: { reports: 0, appeals: 0, tickets: 0 }, items: [] },
      });
    }
    return route.fulfill({
      json: {
        items: [],
        total: 0,
        data: [],
        meta: { total: 0, page: 1, limit: 20, totalPages: 1 },
      },
    });
  });
}

for (const [label, viewport, limit] of [
  ['on a phone', { width: 390, height: 844 }, 330],
  ['on desktop', { width: 1280, height: 800 }, 480],
] as const) {
  test(`a kept verification opens with a reason ${label}`, async ({
    page,
  }, info) => {
    const opened: unknown[] = [];
    await page.setViewportSize(viewport);
    await staff(page, opened);
    await page.goto('http://admin.localhost:5173/company-verifications');
    const main = page.locator('#admin-content');
    await main.getByRole('button', { name: /^(Guardadas|Kept)$/ }).click();
    await main.getByRole('searchbox').fill('espiga');
    await main.getByRole('button', { name: /^(Buscar|Search)$/ }).click();

    const card = page.getByTestId('kept-company-app-1');
    const number = card.getByRole('button', { name: /número|number/ });
    await expect(number).toBeDisabled();
    await card.getByRole('combobox').selectOption('CLAIM');
    await number.click();
    await expect(card.getByText('B12345674')).toBeVisible();
    expect(opened).toEqual([{ reason: 'CLAIM' }]);

    const middle = viewport.width / 2;
    for (const box of await main
      .locator('article, article button, article select, form input')
      .all()) {
      const { width } = (await box.boundingBox())!;
      expect(width).toBeLessThanOrEqual(limit);
    }
    // A long file name stays inside its card.
    const edge = (await card.boundingBox())!;
    for (const button of await card.getByRole('button').all()) {
      const { x, width } = (await button.boundingBox())!;
      expect(x).toBeGreaterThanOrEqual(edge.x);
      expect(x + width).toBeLessThanOrEqual(edge.x + edge.width);
    }
    if (viewport.width === 390) {
      const { x, width } = (await card.boundingBox())!;
      expect(Math.abs(x + width / 2 - middle)).toBeLessThanOrEqual(2);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await page.screenshot({
      path: info.outputPath('kept.png'),
      fullPage: true,
    });
  });
}
