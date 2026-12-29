import { expect, test } from '@playwright/test';
import { testProfile } from './helpers/session';
import { feedStory, openHomeWithStories, storyAtRest } from './helpers/stories';

/**
 * Promoting one's own story in a real browser with the network stubbed: from
 * the story as it plays to the page it is paid on.
 */

const HOUR = 3_600_000;
const CHECKOUT = 'https://checkout.stripe.com/c/pay/cs_test_story';

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  test(`one's own story is promoted from the viewer at ${width}×${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const expiresAt = new Date(Date.now() + 40 * HOUR).toISOString();
    await openHomeWithStories(
      page,
      [
        feedStory('mine', {
          profileId: 'user1',
          profile: testProfile(),
          expiresAt,
          _count: { views: 128 },
        }),
      ],
      { accountType: 'CREATOR' },
    );
    await page.route('**/api/v1/creator/promotions/on-sale', (route) =>
      route.fulfill({ json: { onSale: true } }),
    );
    const asked: Record<string, string>[] = [];
    await page.route(/api\/v1\/creator\/promotions\/audience/, (route) => {
      const query = Object.fromEntries(
        new URL(route.request().url()).searchParams,
      );
      asked.push(query);
      const days = Number(query.durationDays);
      return route.fulfill({
        json: {
          peopleRange: { from: 12000, to: 15000 },
          people: 12000,
          maxShows: Number(query.dailyBudget) * days * 200,
          notPromotable: null,
          endsAt:
            days === 2
              ? expiresAt
              : new Date(Date.now() + 24 * HOUR).toISOString(),
        },
      });
    });
    let bought: unknown;
    await page.route(/api\/v1\/creator\/promotions$/, (route) => {
      bought = route.request().postDataJSON();
      return route.fulfill({
        status: 201,
        json: { url: CHECKOUT, promotionId: 'promo' },
      });
    });
    await page.route('https://checkout.stripe.com/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<h1>Pago</h1>' }),
    );

    await page.getByRole('button', { name: 'Tu historia' }).click();
    await storyAtRest(page);

    // Beside what else its author can do, in one line and within the screen.
    const promote = page.getByRole('button', { name: 'Promocionar' });
    const [views, button, bin] = await Promise.all(
      [
        page.getByRole('button', { name: /128 Vistas/ }),
        promote,
        page.getByRole('button', { name: 'Eliminar esta historia' }),
      ].map((one) => one.boundingBox()),
    );
    if (!views || !button || !bin) throw new Error('no actions');
    expect(button.height).toBe(48);
    expect(button.x).toBeGreaterThanOrEqual(views.x + views.width);
    expect(bin.x).toBeGreaterThanOrEqual(button.x + button.width);
    expect(bin.x + bin.width).toBeLessThanOrEqual(width);
    expect(button.y + button.height / 2).toBeCloseTo(
      views.y + views.height / 2,
      0,
    );

    await promote.click();
    const dialog = page.getByRole('dialog', {
      name: 'Promocionar una historia',
    });
    await expect(dialog.getByText('12.000–15.000 personas')).toBeVisible();
    await expect(dialog).toContainText(/Termina el \d+ de/);
    expect((await dialog.boundingBox())?.width).toBeLessThanOrEqual(480);

    // The story waits while the window is open.
    const played = () =>
      page
        .getByTestId('story-progress')
        .locator('> div > div')
        .first()
        .evaluate((bar: HTMLElement) => bar.style.width);
    const stoppedAt = await played();
    await dialog.getByRole('button', { name: '2 días' }).click();
    await dialog.getByRole('button', { name: /^10/ }).click();
    await expect(dialog).toContainText(/Termina con la historia, el \d+ de/);
    await expect(dialog.getByText('4000 veces')).toBeVisible();
    expect(await played()).toBe(stoppedAt);

    const pay = dialog.getByRole('button', { name: /^Pagar 20/ });
    await expect(pay).toBeDisabled();
    await dialog.getByRole('checkbox').check();
    await pay.click();
    await page.waitForURL(CHECKOUT);

    expect(bought).toEqual({
      withdrawalConsent: true,
      targetType: 'story',
      targetId: 'mine',
      dailyBudget: 10,
      durationDays: 2,
      currency: 'EUR',
      languages: ['es'],
    });
    expect(asked.at(-1)).toMatchObject({ storyId: 'mine', durationDays: '2' });
    expect(asked.every((query) => !('postId' in query))).toBe(true);
  });
}
