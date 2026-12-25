import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';

/** The video connection is held open without a server. */
export async function holdVideoConnection(page: Page) {
  await page.routeWebSocket(/livekit/, () => {});
  await page.route(/livekit\.(cloud|e2e\.invalid)/, () => {});
}

/**
 * No broadcast reaches the browser under test: the photograph of a concert goes
 * where the video would be. Nobody can be recognized in it.
 */
export async function showScene(page: Page) {
  const photo = readFileSync(
    path.join('src', 'assets', 'marketing', 'photos', 'concert.webp'),
    'base64',
  );
  const waiting = page.getByText(/^(Esperando transmisión|Waiting for)/);
  await waiting.waitFor();
  await waiting.evaluate((element, picture) => {
    const still = document.createElement('img');
    still.src = `data:image/webp;base64,${picture}`;
    still.alt = '';
    still.style.cssText =
      'position:absolute;inset:0;width:100%;height:100%;object-fit:cover';
    // The waiting text fills the area of the video.
    element.replaceChildren(still);
  }, photo);
}
