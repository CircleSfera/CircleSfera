import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { prepareAuthenticatedSession, testPost } from './helpers/session';

/**
 * Stored files in the native apps. The app runs on another origin than the
 * API, as in the iOS and Android apps, and says it is native (Capacitor reads
 * window.CapacitorCustomPlatform). No cookie reaches /uploads/ here, and the
 * files answer only at a granted address (/uploads/g/<grant>/...), as nginx
 * does for a request with no session: every picture, avatar and video of the
 * feed must be asked for at its granted address, and none at its own.
 */
// The API's origin, as the app is built with it (CI: another port). A
// relative address is the app's own origin, read when a test runs.
const apiOrigin = () =>
  new URL(
    process.env.VITE_API_URL || 'http://localhost:3000',
    test.info().project.use.baseURL,
  ).origin;
const GRANT = 'GRANT1';
const PHOTO = readFileSync(new URL('./fixtures/post-4x5.jpg', import.meta.url));
const VIDEO = readFileSync(
  new URL('./fixtures/frame-20s.mp4', import.meta.url),
);
const STREAM_FOLDER = '0f8e2d3c-1a2b-4c5d-8e9f-0a1b2c3d4e5f';

const author = (id: string, avatar: string) => ({
  id,
  userId: id,
  username: id,
  fullName: id,
  avatar,
  bio: null,
  standardUrl: null,
  thumbnailUrl: null,
  website: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

// One avatar at the API's full address, the rest relative to it.
const feed = () => [
  testPost({
    id: 'post-photo',
    caption: 'Foto',
    profileId: 'ana',
    profile: author('ana', '/uploads/avatars/ana.jpg'),
    media: [
      {
        id: 'm-photo',
        url: '/uploads/posts/photo.jpg',
        thumbnailUrl: '/uploads/posts/photo-thumb.jpg',
        type: 'image',
        order: 0,
      },
    ],
  }),
  testPost({
    id: 'post-video',
    caption: 'Vídeo',
    profileId: 'bruno',
    profile: author('bruno', `${apiOrigin()}/uploads/avatars/bruno.jpg`),
    media: [
      {
        id: 'm-video',
        url: '/uploads/posts/clip.mp4',
        type: 'video',
        order: 0,
      },
    ],
  }),
];

const STREAM_POST = testPost({
  id: 'post-stream',
  caption: 'Stream',
  profileId: 'carla',
  profile: author('carla', '/uploads/avatars/carla.jpg'),
  media: [
    {
      id: 'm-stream',
      url: '/uploads/posts/clip.mp4',
      standardUrl: `/uploads/${STREAM_FOLDER}/master.m3u8`,
      type: 'video',
      order: 0,
    },
  ],
});

interface Traffic {
  /** Paths asked for grants. */
  asked: string[];
  /** Stored files answered at a granted address. */
  granted: string[];
  /** Stored files asked for at their own address: refused. */
  plain: string[];
}

async function openFeed(
  page: Page,
  {
    native,
    signedIn = true,
    posts = feed(),
  }: { native: boolean; signedIn?: boolean; posts?: unknown[] },
): Promise<Traffic> {
  const traffic: Traffic = { asked: [], granted: [], plain: [] };
  const API = apiOrigin();
  if (native) {
    await page.addInitScript(() => {
      (
        window as unknown as { CapacitorCustomPlatform: { name: string } }
      ).CapacitorCustomPlatform = { name: 'ios' };
    });
  }
  await prepareAuthenticatedSession(page, { scenario: 'grants' });
  if (!signedIn) {
    // Signed out from the start: the state above, written at every load,
    // is taken away again.
    await page.addInitScript(() => {
      localStorage.removeItem('auth-storage');
    });
  }
  const origin = new URL(test.info().project.use.baseURL ?? '').origin;

  await page.route('**/api/v1/feed/**', (route) =>
    route.fulfill({
      status: 200,
      json: {
        data: posts,
        meta: { total: posts.length, page: 1, limit: 10, totalPages: 1 },
      },
    }),
  );
  await page.route('**/api/v1/auth/refresh', (route) =>
    route.fulfill({ status: signedIn ? 200 : 401, json: {} }),
  );
  await page.route('**/api/v1/media/grants', async (route) => {
    const { paths } = route.request().postDataJSON() as { paths: string[] };
    traffic.asked.push(...paths);
    if (!signedIn) {
      return route.fulfill({ status: 401, json: { message: 'Unauthorized' } });
    }
    return route.fulfill({
      status: 200,
      json: {
        expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        urls: Object.fromEntries(
          paths.map((path) => [
            path,
            path.replace('/uploads/', `/uploads/g/${GRANT}/`),
          ]),
        ),
      },
    });
  });
  // Stored files, on the API's origin or the app's own.
  await page.route(/\/uploads\//, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith(`/uploads/g/${GRANT}/`) && url.origin === API) {
      traffic.granted.push(url.pathname);
      const headers = { 'access-control-allow-origin': origin };
      if (url.pathname.endsWith('.m3u8')) {
        return route.fulfill({
          status: 200,
          headers,
          contentType: 'application/vnd.apple.mpegurl',
          body: '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:4.0,\n720/part-0.ts\n#EXT-X-ENDLIST\n',
        });
      }
      const video = /\.(mp4|ts)$/.test(url.pathname);
      return route.fulfill({
        status: 200,
        headers,
        contentType: video ? 'video/mp4' : 'image/jpeg',
        body: video ? VIDEO : PHOTO,
      });
    }
    traffic.plain.push(url.pathname);
    return route.fulfill({ status: 403, body: '' });
  });

  await page.goto('/');
  return traffic;
}

const storedImages = (page: Page) =>
  page.locator('img[src*="/uploads/"], img[data-grant-src]');

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  test.describe(`at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });

    test('the native app loads feed pictures, avatars and a video at granted addresses, none at its own', async ({
      page,
    }) => {
      const traffic = await openFeed(page, { native: true });
      const API = apiOrigin();
      const photo = page.locator('img[src*="/uploads/g/GRANT1/posts/photo"]');
      await expect(photo.first()).toBeVisible();
      await expect
        .poll(() =>
          photo
            .first()
            .evaluate(
              (img: HTMLImageElement) => img.complete && img.naturalWidth,
            ),
        )
        .toBeGreaterThan(0);
      // The full picture replaces the small one once a copy loaded out of
      // the page (new Image()) has loaded: that copy got its grant too.
      const full = page.locator(
        `img[src="${API}/uploads/g/${GRANT}/posts/photo.jpg"]`,
      );
      await expect(full.first()).not.toHaveClass(/blur-xl/);

      for (const avatar of ['ana', 'bruno']) {
        const images = page.locator(
          `img[src="${API}/uploads/g/${GRANT}/avatars/${avatar}.jpg"]`,
        );
        await expect(images.first()).toBeAttached();
        // Every element showing the avatar, not only the first.
        await expect
          .poll(() =>
            images.evaluateAll((all) =>
              all.every((el) => (el as HTMLImageElement).naturalWidth > 0),
            ),
          )
          .toBe(true);
      }
      // The picture fades in from the small one over half a second.
      await page.waitForTimeout(600);
      await page.screenshot({
        path: test.info().outputPath(`native-grants-top-${viewport.width}.png`),
      });

      const video = page.locator(
        `video[src="${API}/uploads/g/${GRANT}/posts/clip.mp4"]`,
      );
      await video.first().scrollIntoViewIfNeeded();
      await expect
        .poll(() =>
          video.first().evaluate((el: HTMLVideoElement) => el.readyState),
        )
        .toBeGreaterThanOrEqual(1);
      // Asked to play while it waited for its grant, it plays once it has it.
      await expect
        .poll(() =>
          video
            .first()
            .evaluate(
              (el: HTMLVideoElement) => !el.paused && el.currentTime > 0,
            ),
        )
        .toBe(true);

      // Every stored file of the page is at its granted address.
      const addresses = await storedImages(page).evaluateAll((images) =>
        images.map((img) => img.getAttribute('src') ?? ''),
      );
      expect(addresses.length).toBeGreaterThan(0);
      for (const address of addresses) {
        expect(address.startsWith(`${API}/uploads/g/${GRANT}/`)).toBe(true);
      }
      expect(traffic.granted).toEqual(
        expect.arrayContaining([
          `/uploads/g/${GRANT}/posts/clip.mp4`,
          `/uploads/g/${GRANT}/avatars/ana.jpg`,
        ]),
      );
      expect(traffic.plain).toEqual([]);
      await page.screenshot({
        path: test.info().outputPath(`native-grants-${viewport.width}.png`),
      });
    });

    test('with no session the native app gets no grant and loads no stored file', async ({
      page,
    }) => {
      const traffic = await openFeed(page, { native: true, signedIn: false });

      // The public start page, with all it loads.
      await expect(page.getByRole('main')).toBeVisible();
      await page.waitForLoadState('networkidle');
      // Not asked for, rather than asked for and refused.
      expect(traffic.asked).toEqual([]);
      expect(traffic.plain).toEqual([]);
      expect(traffic.granted).toEqual([]);
      await page.screenshot({
        path: test.info().outputPath(`native-signed-out-${viewport.width}.png`),
      });
    });
  });
}

test.describe('at 390×844', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('a stream is asked for at its granted address, and its parts with the same grant', async ({
    page,
  }) => {
    const traffic = await openFeed(page, {
      native: true,
      posts: [STREAM_POST],
    });

    await expect
      .poll(() => traffic.granted)
      .toEqual(
        expect.arrayContaining([
          `/uploads/g/${GRANT}/${STREAM_FOLDER}/master.m3u8`,
          `/uploads/g/${GRANT}/${STREAM_FOLDER}/720/part-0.ts`,
        ]),
      );
    expect(traffic.asked).toContain(`/uploads/${STREAM_FOLDER}/master.m3u8`);
    expect(traffic.plain).toEqual([]);
  });

  test('the web app asks for no grant and gives stored files their own address', async ({
    page,
  }) => {
    const traffic = await openFeed(page, { native: false });

    const photo = page.locator('img[src*="/uploads/posts/photo"]');
    await expect(photo.first()).toBeAttached();
    await expect.poll(() => traffic.plain.length).toBeGreaterThan(0);
    expect(traffic.asked).toEqual([]);
    expect(traffic.granted).toEqual([]);
    expect(await page.locator('[data-grant-src]').count()).toBe(0);
  });
});
