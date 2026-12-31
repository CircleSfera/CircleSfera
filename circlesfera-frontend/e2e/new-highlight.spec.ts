import { expect, test } from '@playwright/test';
import { prepareAuthenticatedSession } from './helpers/session';

const PIXEL =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=';

test('a highlight shows on the profile as soon as it is made', async ({
  page,
}) => {
  const { user, profile } = await prepareAuthenticatedSession(page);
  const made: unknown[] = [];
  await page.route(`**/api/v1/profiles/${user.username}`, (route) =>
    route.fulfill({ status: 200, json: profile }),
  );
  await page.route('**/api/v1/stories/archive', (route) =>
    route.fulfill({
      status: 200,
      json: [
        {
          id: 'story-1',
          url: PIXEL,
          mediaType: 'IMAGE',
          createdAt: new Date().toISOString(),
        },
      ],
    }),
  );
  await page.route(`**/api/v1/highlights/profile/${user.id}`, (route) =>
    route.fulfill({ status: 200, json: made }),
  );
  await page.route('**/api/v1/highlights', async (route) => {
    const { title } = route.request().postDataJSON();
    const highlight = { id: 'highlight-1', title, coverUrl: PIXEL };
    made.push(highlight);
    await route.fulfill({ status: 201, json: highlight });
  });

  await page.goto(`/${user.username}`);
  await page.getByRole('button', { name: 'Nuevo', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Historia' }).click();
  await dialog.getByRole('button', { name: 'Siguiente' }).click();
  await dialog.getByPlaceholder('Nombre del Destacado').fill('Verano');
  await dialog.getByRole('button', { name: 'Hecho' }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByRole('link', { name: 'Verano' })).toBeVisible();
});
