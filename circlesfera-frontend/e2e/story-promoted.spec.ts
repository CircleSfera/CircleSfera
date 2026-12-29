import path from 'node:path';
import { expect, test } from '@playwright/test';
import { testProfile } from './helpers/session';
import {
  feedStory,
  openHomeWithStories,
  playStoriesOf,
  storyAtRest,
} from './helpers/stories';

/**
 * A story its author pays to show between those of others, in a real browser
 * with the network stubbed: it takes the place of one more person, says that
 * it is promoted, is told as shown once, and leaves when its author is hidden.
 */

const id = (n: number) => `3f0c1a52-7d4e-4b8a-9c21-00000000000${n}`;

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  test(`a promoted story plays between two people at ${width}×${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const told: string[] = [];
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (request.method() !== 'GET') told.push(pathname);
    });
    const ofPromoted = (what: RegExp) => told.filter((one) => what.test(one));
    let watching: string | null = null;
    await openHomeWithStories(
      page,
      ['bea', 'carla', 'dani', 'eva'].map((profileId, at) =>
        feedStory(id(at + 1), {
          profileId,
          createdAt: new Date(Date.now() - at * 60_000).toISOString(),
        }),
      ),
    );
    await page.route('**/uploads/promoted.jpg', (route) =>
      route.fulfill({
        path: path.join('e2e', 'fixtures', 'post-4x5-coffee.jpg'),
      }),
    );
    await page.route('**/api/v1/feed/between-stories**', (route) => {
      watching = new URL(route.request().url()).searchParams.get('watching');
      return route.fulfill({
        json: {
          data: [
            {
              ...feedStory(id(9), {
                url: 'https://cdn.example.com/uploads/promoted.jpg',
                profileId: 'cafe',
                profile: testProfile({
                  id: 'cafe',
                  userId: 'cafe',
                  username: 'cafe_de_la_plaza_mayor',
                }),
              }),
              isStory: true,
              isPromoted: true,
              promotionId: 'promo',
              promotionCountries: ['ES', 'PT'],
              promotionLanguages: ['es'],
            },
          ],
        },
      });
    });
    const next = async () => {
      const frame = await page.getByTestId('story-frame').boundingBox();
      if (!frame) throw new Error('no story');
      await page.mouse.click(frame.x + frame.width * 0.8, height / 2);
      await storyAtRest(page);
    };
    const playing = (text: string) =>
      expect(page.getByText(text, { exact: true })).toBeAttached();
    const promoted = 'Historia 1 de 1 de cafe_de_la_plaza_mayor. Promocionado';

    await playStoriesOf(page, 'bea');
    expect(watching).toBe([1, 2, 3, 4].map(id).join(','));
    await next();
    await next();
    await playing('Historia 1 de 1 de dani');
    expect(ofPromoted(/promotions/)).toEqual([]);
    await next();

    // It says whose it is and that it is promoted, clear of the buttons, and
    // is answered as any other.
    await playing(promoted);
    const label = page.getByRole('button', {
      name: 'Promocionado. ¿Por qué veo esto?',
    });
    await expect(label).toBeVisible();
    const menu = page.getByRole('button', { name: 'Más opciones' });
    const name = page.getByRole('link', { name: 'cafe_de_la_plaza_mayor' });
    const [nameBox, menuBox] = await Promise.all([
      name.boundingBox(),
      menu.boundingBox(),
    ]);
    if (!nameBox || !menuBox) throw new Error('no header');
    expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(menuBox.x);
    expect(menuBox.width).toBe(44);
    expect(menuBox.height).toBe(44);
    await expect(page.getByPlaceholder('Responder...')).toBeVisible();
    await expect
      .poll(() => ofPromoted(/promotions/))
      .toEqual(['/api/v1/creator/promotions/promo/view']);
    expect(ofPromoted(new RegExp(`stories/${id(9)}/view$`))).toHaveLength(1);

    // Why it is shown: who paid, and who it is for.
    await label.click();
    await expect(
      page.getByText(
        '@cafe_de_la_plaza_mayor ha pagado para promocionar esta historia.',
      ),
    ).toBeVisible();
    await expect(
      page.getByText('Se muestra a personas de España y Portugal.'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Cerrar diálogo' }).click();

    // Gone back to, it is not told again.
    await next();
    await playing('Historia 1 de 1 de eva');
    await page.keyboard.press('ArrowLeft');
    await storyAtRest(page);
    await playing(promoted);
    expect(ofPromoted(/promotions/)).toHaveLength(1);

    // Hidden, the stories go on, and it is passed over both ways.
    await menu.click();
    await page
      .getByRole('button', {
        name: 'Ocultar los anuncios de cafe_de_la_plaza_mayor',
      })
      .click();
    await storyAtRest(page);
    await playing('Historia 1 de 1 de eva');
    expect(ofPromoted(/placements\/hidden\/cafe$/)).toHaveLength(1);
    await page.keyboard.press('ArrowLeft');
    await storyAtRest(page);
    await playing('Historia 1 de 1 de dani');
  });
}
