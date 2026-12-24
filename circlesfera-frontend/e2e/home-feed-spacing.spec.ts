import { expect, test } from '@playwright/test';
import {
  prepareAuthenticatedSession,
  testPost,
  testProfile,
} from './helpers/session';

/**
 * Home keeps in the page only the posts near the screen and gives each one
 * its place. When more posts arrive, the ones already there keep the place
 * their height asks for: none is laid over the next.
 */
test.use({ viewport: { width: 390, height: 844 } });

test('no post is laid over the next when more posts arrive', async ({
  page,
}) => {
  await prepareAuthenticatedSession(page);
  const posts = Array.from({ length: 12 }, (_, index) =>
    testPost({
      id: `post-${index}`,
      profile: testProfile(),
      caption: `Post number ${index}`,
      media: [
        {
          id: `media-${index}`,
          url: '/favicon.png',
          type: 'image',
          order: 0,
        },
      ],
    }),
  );
  await page.route('**/api/v1/feed/**', (route) => {
    const at = Number(new URL(route.request().url()).searchParams.get('page'));
    const first = ((at || 1) - 1) * 4;
    return route.fulfill({
      status: 200,
      json: {
        data: posts.slice(first, first + 4),
        meta: { total: posts.length, page: at || 1, limit: 4, totalPages: 3 },
      },
    });
  });
  await page.goto('/');
  await page.getByText('Post number 0').waitFor();

  const overlaps = () =>
    page.locator('.glass-panel-post').evaluateAll((cards) => {
      const boxes = cards
        .map((card) => card.getBoundingClientRect())
        .sort((a, b) => a.top - b.top);
      return boxes
        .slice(1)
        .map((box, index) => Math.round(boxes[index].bottom - box.top))
        .filter((over) => over > 0);
    });
  for (const seen of [3, 7, 11]) {
    for (let step = 0; step < 40; step++) {
      if (await page.getByText(`Post number ${seen}`).count()) break;
      await page.mouse.wheel(0, 500);
      await page.waitForTimeout(100);
    }
    await expect(page.getByText(`Post number ${seen}`)).toBeAttached();
    await page.waitForTimeout(400);
    expect(await overlaps(), `when post ${seen} is there`).toEqual([]);
  }

  // Nor after coming back from the screen of Frames, which holds the page
  // still while it is open.
  await page.getByRole('link', { name: 'Frames' }).click();
  await expect(page).toHaveURL(/\/frames/);
  await page.goBack();
  await page.locator('.glass-panel-post').nth(1).waitFor();
  await page.waitForTimeout(400);
  expect(await overlaps(), 'back from Frames').toEqual([]);
});
