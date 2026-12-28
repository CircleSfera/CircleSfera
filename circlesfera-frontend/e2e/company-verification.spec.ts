import { expect, type Page, test } from '@playwright/test';
import { undersizedControls } from './helpers/control-sizes';
import { prepareAuthenticatedSession } from './helpers/session';

/**
 * The company verification of a Business Profile: the country chosen decides
 * what is asked, and the application goes with it.
 */
const view = (application: object | null) => ({
  isOwner: true,
  onBusinessPlan: true,
  identityVerified: true,
  dnsRecord: 'circlesfera-verification=tok',
  metaTag: '<meta name="circlesfera-verification" content="tok">',
  application,
});

async function prepare(page: Page) {
  await prepareAuthenticatedSession(page, { accountType: 'BUSINESS' });
  const saved: Record<string, unknown>[] = [];
  await page.route('**/api/v1/company-verification', async (route) => {
    if (route.request().method() === 'PUT') {
      saved.push(route.request().postDataJSON());
    }
    const last = saved.at(-1);
    await route.fulfill({
      status: 200,
      json: view(
        last
          ? {
              id: 'a1',
              status: 'DRAFT',
              viesValid: null,
              domainProvedAt: null,
              emailAddress: null,
              emailCodeExpiresAt: null,
              emailVerifiedAt: null,
              submittedAt: null,
              decidedAt: null,
              documents: [],
              ...last,
            }
          : null,
      ),
    });
  });
  return saved;
}

for (const [label, viewport] of [
  ['on a phone', { width: 390, height: 844 }],
  ['on desktop', { width: 1280, height: 800 }],
] as const) {
  test.describe(label, () => {
    test.use({ viewport });

    test('a company outside the EU gives its number and the day of its document', async ({
      page,
    }) => {
      const saved = await prepare(page);
      await page.goto('/accounts/company');
      const form = page.getByTestId('company-details');
      await expect(form.getByLabel('País de registro')).toBeVisible();
      await expect(form.getByLabel('Nombre legal')).toHaveCount(0);

      await form.getByLabel('País de registro').selectOption('MX');
      await form.getByLabel('Nombre legal').fill('Acme SA');
      await form.getByLabel('Número fiscal o de registro').fill('ABC010203XY1');
      const issued = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);
      await form.getByLabel('Fecha del documento de registro').fill(issued);
      await form.getByLabel('Dominio de la web').fill('acme.mx');
      expect(await undersizedControls(page)).toEqual([]);
      await form.getByRole('button', { name: 'Continuar' }).click();

      const draft = page.getByTestId('company-draft');
      await expect(draft).toContainText('México · ABC010203XY1');
      await expect(draft).toContainText('emitido en los últimos 12 meses');
      // What happens with the documents is said where they are uploaded.
      await expect(page.getByTestId('company-documents')).toContainText(
        'guardamos los documentos mientras la verificación siga vigente y 12 meses más. Si no, se borran al decidir.',
      );
      expect(saved).toEqual([
        {
          kind: 'COMPANY',
          legalName: 'Acme SA',
          country: 'MX',
          taxId: null,
          registrationNumber: 'ABC010203XY1',
          registryDocumentIssuedOn: issued,
          domain: 'acme.mx',
        },
      ]);
    });
  });
}
