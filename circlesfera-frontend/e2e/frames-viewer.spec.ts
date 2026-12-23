import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { undersizedControls } from './helpers/control-sizes';
import {
  prepareAuthenticatedSession,
  testPost,
  testProfile,
} from './helpers/session';

const FRAME_VIDEO = readFileSync(
  path.join(import.meta.dirname, 'fixtures', 'frame-20s.mp4'),
);

/**
 * The frames viewer: the frame keeps its 9:16 shape on a phone, text is at
 * least 12 px and the controls over the video are at size.
 *
 * Answers what the server knows of the follow: a test that changes it says so
 * there, as the Frames are asked for again after a follow.
 */
async function openFrames(
  page: Page,
  followStatus: 'NONE' | 'PENDING' | 'ACCEPTED' = 'NONE',
) {
  await prepareAuthenticatedSession(page);
  const server = { followStatus };
  const ana = {
    ...testProfile(),
    id: 'profile-ana',
    userId: 'user-ana',
    username: 'ana',
  };
  const frame = (index: number) =>
    testPost({
      id: `frame-${index}`,
      type: 'FRAME',
      profileId: 'profile-ana',
      profile: ana,
      followStatus: server.followStatus,
      caption:
        'Atardecer en la costa con @bea, una tarde larga para recordar, de las que no se olvidan nunca jamás. #verano',
      location: 'Cádiz, España',
      likesCount: 1280,
      _count: { likes: 1280, comments: 42 },
      media: [
        {
          id: `media-${index}`,
          url: 'https://cdn.example.com/frame.mp4',
          type: 'video',
          order: 0,
        },
      ],
    });
  await page.route('**/api/v1/posts/frames**', (route) =>
    route.fulfill({
      status: 200,
      json: {
        data: [0, 1].map(frame),
        meta: { total: 2, page: 1, limit: 10, totalPages: 1 },
      },
    }),
  );
  await page.route('**/cdn.example.com/**', (route) =>
    route.fulfill({ body: FRAME_VIDEO, contentType: 'video/mp4' }),
  );
  await page.goto('/frames');
  await expect(
    page.getByRole('link', { name: 'ana', exact: true }).first(),
  ).toBeVisible();
  return server;
}

async function expectInOrder(page: Page) {
  // Links inside the caption are text, not controls of their own.
  const small = await undersizedControls(page, {
    inlineLinks: '[data-frame-caption] a',
  });
  expect(small).toEqual([]);

  const text = await page.evaluate(() => {
    const found = new Set<string>();
    const main = document.querySelector('main');
    if (!main) return ['no main'];
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const content = walker.currentNode.textContent?.trim();
      const parent = walker.currentNode.parentElement;
      if (!content || !parent) continue;
      const box = parent.getBoundingClientRect();
      if (box.width < 1 || box.height < 1 || box.top > window.innerHeight) {
        continue;
      }
      const size = Number.parseFloat(getComputedStyle(parent).fontSize);
      if (size < 12) found.add(`${size}px "${content.slice(0, 20)}"`);
    }
    return [...found];
  });
  expect(text).toEqual([]);
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the frame is 9:16, not stretched to the height of the screen', async ({
    page,
  }) => {
    await openFrames(page);
    const frame = await page.locator('[data-index="0"]').boundingBox();
    expect(frame).not.toBeNull();
    const ratio = (frame?.width ?? 0) / (frame?.height ?? 1);
    expect(ratio).toBeGreaterThan(0.55);
    expect(ratio).toBeLessThan(0.58);
    await expectInOrder(page);
  });
});

test.describe('on a short phone', () => {
  test.use({ viewport: { width: 375, height: 667 } });

  test('the frame is still 9:16 when the height left is what limits it', async ({
    page,
  }) => {
    await openFrames(page);
    const frame = await page.locator('[data-index="0"]').boundingBox();
    expect(frame).not.toBeNull();
    const ratio = (frame?.width ?? 0) / (frame?.height ?? 1);
    expect(ratio).toBeGreaterThan(0.55);
    expect(ratio).toBeLessThan(0.58);
    // It fits between the bars: nothing of it is cut off.
    expect(frame?.height ?? 0).toBeLessThanOrEqual(667 - 52 - 48);
    await expectInOrder(page);
  });
});

test.describe('on desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('text and controls are at size', async ({ page }) => {
    await openFrames(page);
    await expectInOrder(page);
  });
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
]) {
  test.describe(`following from a Frame, at ${viewport.width} px`, () => {
    test.use({ viewport });

    test('says who is followed and who was asked, with no request for each', async ({
      page,
    }, info) => {
      const checks: string[] = [];
      page.on('request', (request) => {
        if (request.url().includes('/follow/')) checks.push(request.url());
      });
      const button = page.locator('[data-index="0"]').getByRole('button', {
        name: /^(Seguir|Solicitado)$/,
      });

      await openFrames(page, 'ACCEPTED');
      await expect(button).toHaveCount(0);
      await page.screenshot({ path: info.outputPath('followed.png') });

      await openFrames(page, 'PENDING');
      await expect(button).toHaveText('Solicitado');
      await expect(button).toBeDisabled();
      await page.screenshot({ path: info.outputPath('requested.png') });

      await openFrames(page, 'NONE');
      await expect(button).toHaveText('Seguir');
      await page.screenshot({ path: info.outputPath('not-followed.png') });
      expect(checks).toEqual([]);
    });

    test('a tap asks a private account once, and says so', async ({ page }) => {
      const server = await openFrames(page);
      let asked = 0;
      await page.route('**/api/v1/users/ana/follow', (route) => {
        asked++;
        server.followStatus = 'PENDING';
        return route.fulfill({
          status: 201,
          json: { following: false, status: 'PENDING' },
        });
      });
      const frame = page.locator('[data-index="0"]');

      await frame.getByRole('button', { name: 'Seguir' }).click();

      await expect(
        frame.getByRole('button', { name: 'Solicitado' }),
      ).toBeDisabled();
      expect(asked).toBe(1);
    });

    test('a follow that fails says why, and can be tried again', async ({
      page,
    }, info) => {
      await openFrames(page);
      await page.route('**/api/v1/users/ana/follow', (route) =>
        route.fulfill({
          status: 403,
          json: { statusCode: 403, message: 'EMAIL_NOT_VERIFIED' },
        }),
      );
      const button = page
        .locator('[data-index="0"]')
        .getByRole('button', { name: 'Seguir' });

      await button.click();

      await expect(
        page.getByText('Verifica tu email para hacer esto.'),
      ).toBeVisible();
      await expect(button).toBeEnabled();
      await page.waitForTimeout(300);
      await page.screenshot({ path: info.outputPath('follow-failed.png') });
    });
  });
}
