import { expect, type Page, test } from '@playwright/test';
import { prepareAuthenticatedSession } from './helpers/session';

// Settings → Privacy: a Profile the server lets choose it decides whether its
// public posts may appear in search engines, and is told beside the switch
// that results already shown take a while to go. A Profile the server leaves
// out is not offered the choice at all.
const SHOTS = process.env.SEARCH_ENGINES_SHOTS;

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  // The switch's thumb slides; the picture waits for it to stop.
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

const LABEL =
  'Permitir que tus fotos y vídeos públicos aparezcan en los buscadores';
const HELP =
  'Si lo desactivas, los resultados que los buscadores ya muestran pueden tardar un tiempo en desaparecer.';

async function answerSettings(page: Page, settings: Record<string, unknown>) {
  const saved: Record<string, unknown>[] = [];
  await page.route(/api\/v1\/users\/me\/settings$/, (route) => {
    if (route.request().method() === 'PUT') {
      saved.push(route.request().postDataJSON());
      return route.fulfill({ status: 200, json: {} });
    }
    return route.fulfill({ status: 200, json: settings });
  });
  return saved;
}

for (const [name, size] of [
  ['phone', { width: 390, height: 844 }],
  ['desktop', { width: 1280, height: 800 }],
] as const) {
  test(`search engines choice on a ${name}`, async ({ page }) => {
    await page.setViewportSize(size);
    await prepareAuthenticatedSession(page, { accountType: 'CREATOR' });
    const saved = await answerSettings(page, {
      allowStoryShares: true,
      postsInSearchEngines: true,
    });

    await page.goto('/accounts/privacy');
    const choice = page.getByRole('checkbox', { name: LABEL });
    await expect(choice).toBeChecked();
    await expect(page.getByText(HELP)).toBeVisible();

    // The switch offers the whole touch target, and its text is readable.
    const target = await choice.locator('xpath=..').boundingBox();
    expect(target?.height).toBeGreaterThanOrEqual(44);
    expect(target?.width).toBeGreaterThanOrEqual(44);
    const helpSize = await page
      .getByText(HELP)
      .evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize));
    expect(helpSize).toBeGreaterThanOrEqual(12);
    await shot(page, `${name}-on`);

    await choice.locator('xpath=..').click();
    await expect(choice).not.toBeChecked();
    await expect.poll(() => saved).toEqual([{ postsInSearchEngines: false }]);
    await shot(page, `${name}-off`);
  });

  test(`no search engines choice for a Profile left out, on a ${name}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    // The client never reads the account type for this: a Creator the server
    // leaves out (no date of birth, say) is not offered the choice.
    await prepareAuthenticatedSession(page, { accountType: 'CREATOR' });
    await answerSettings(page, { allowStoryShares: true });

    await page.goto('/accounts/privacy');
    await expect(
      page.getByRole('checkbox', { name: 'Permitir compartir en historias' }),
    ).toBeEnabled();
    await expect(page.getByRole('checkbox', { name: LABEL })).toHaveCount(0);
    await expect(page.getByText(HELP)).toHaveCount(0);
    await shot(page, `${name}-absent`);
  });
}
