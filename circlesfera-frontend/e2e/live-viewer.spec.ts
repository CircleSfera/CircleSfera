import { expect, type Page, test } from '@playwright/test';
import { undersizedControls } from './helpers/control-sizes';
import { holdVideoConnection, showScene } from './helpers/live';
import { prepareAuthenticatedSession } from './helpers/session';

/**
 * The ways into a live and what waits there, on a stubbed server: the notice
 * that a live has started, which opens it wherever it is pressed, and the
 * invitation to be a guest, sent before the person opened the live.
 */
const SCREENS = [
  { name: '390', width: 390, height: 844 },
  { name: '1280', width: 1280, height: 800 },
];

const pedro = { username: 'pedro', avatar: null };

async function stubLive(
  page: Page,
  invitation: { invitedAt: string; recorded: boolean } | null,
) {
  await page.route('**/api/v1/live/**', (route) =>
    route.fulfill({
      json: {
        id: 'stream-1',
        status: 'LIVE',
        token: 'test-token',
        title: 'Concierto en casa',
        hostId: 'profile-pedro',
        host: { profile: pedro },
        guests: [],
        invitation,
      },
    }),
  );
  await holdVideoConnection(page);
}

for (const { name, width, height } of SCREENS) {
  test.describe(`at ${width}×${height}`, () => {
    test.use({ viewport: { width, height } });

    test('the whole notice of a live opens it', async ({ page }, info) => {
      await prepareAuthenticatedSession(page);
      await stubLive(page, null);
      await page.route(/api\/v1\/notifications(\?|$)/, (route) =>
        route.fulfill({
          json: {
            data: [
              {
                id: 'notice-1',
                type: 'LIVE_STARTED',
                content: 'ha empezado un directo',
                targetType: 'live',
                targetId: 'stream-1',
                read: false,
                createdAt: new Date().toISOString(),
                senderId: 'profile-pedro',
                sender: pedro,
              },
            ],
            meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
          },
        }),
      );

      await page.goto('/notifications');
      const notice = page.getByRole('article');
      const words = notice.getByText('ha empezado un directo');
      await words.waitFor();
      await page.screenshot({ path: info.outputPath(`notice-${name}.png`) });

      // On the words, on the time under them, and by its edge.
      const row = await notice.boundingBox();
      const said = await words.boundingBox();
      if (!row || !said) throw new Error('the notice is not on screen');
      for (const [x, y] of [
        [said.x + said.width / 2, said.y + said.height / 2],
        [said.x + 8, row.y + row.height - 20],
        [row.x + 16, row.y + 4],
      ]) {
        await page.mouse.click(x, y);
        await expect(page).toHaveURL(/\/live\/stream-1$/);
        await page.goBack();
        await words.waitFor();
      }
    });

    test('an invitation sent before opening the live is there to answer', async ({
      page,
    }, info) => {
      await prepareAuthenticatedSession(page);
      await stubLive(page, {
        invitedAt: new Date().toISOString(),
        recorded: true,
      });
      await page.goto('/live/stream-1');

      await expect(
        page.getByText('@pedro te invita a participar en su directo'),
      ).toBeVisible();
      await expect(
        page.getByText(
          'El directo se graba, también tu cámara y tu micrófono.',
        ),
      ).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'Unirme', exact: true }),
      ).toBeVisible();
      expect(await undersizedControls(page)).toEqual([]);
      await showScene(page);
      await page.screenshot({ path: info.outputPath(`invited-${name}.png`) });

      await page.getByRole('button', { name: 'Rechazar' }).click();
      await expect(page.getByText('Invitación en directo')).toBeHidden();
    });
  });
}
