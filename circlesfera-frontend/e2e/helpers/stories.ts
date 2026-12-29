import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { prepareComposerSession } from './composer';
import { type TestAccountType, testProfile } from './session';

/** A drawn scene in the shape of a story. */
const SCENE = path.join('e2e', 'fixtures', 'camera-9x16.jpg');

/** A story of the feed: its picture is a drawn scene. */
export function feedStory(id: string, over: Record<string, unknown> = {}) {
  const profileId = (over.profileId as string) ?? 'bea';
  return {
    id,
    profileId,
    url: `https://cdn.example.com/uploads/${id}.jpg`,
    mediaType: 'image',
    createdAt: new Date().toISOString(),
    isViewed: false,
    profile: testProfile({
      id: profileId,
      userId: profileId,
      username: profileId,
    }),
    ...over,
  };
}

/** Opens the home with these stories, as the server gives them. */
export async function openHomeWithStories(
  page: Page,
  stories: Record<string, unknown>[],
  options: { accountType?: TestAccountType } = {},
) {
  await prepareComposerSession(page, options);
  await page.route('https://cdn.example.com/uploads/**', (route) =>
    route.fulfill({ path: SCENE }),
  );
  await page.route('**/api/v1/stories', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: stories })
      : route.fallback(),
  );
  await page.route('**/api/v1/stories/*/view', (route) =>
    route.fulfill({ json: {} }),
  );
  await page.route('**/api/v1/stories/*/reactions**', (route) =>
    route.fulfill({ json: { data: [], nextCursor: null } }),
  );
  await page.goto('/');
}

/** Opens the stories of a person from the home, once the first has come in. */
export async function playStoriesOf(page: Page, username: string) {
  await page
    .getByRole('button', { name: `Ver historias de ${username}` })
    .click();
  await storyAtRest(page);
}

/** Waits until the story on screen has stopped sliding in. */
export async function storyAtRest(page: Page) {
  const frame = page.getByTestId('story-frame');
  await expect(frame).toHaveCount(1);
  let before = '';
  await expect
    .poll(async () => {
      const now = JSON.stringify(await frame.boundingBox());
      const same = now === before;
      before = now;
      return same;
    })
    .toBe(true);
}
