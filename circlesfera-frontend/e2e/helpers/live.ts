import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';

/** The video connection is held open without a server. */
export async function holdVideoConnection(page: Page) {
  await page.routeWebSocket(/livekit/, () => {});
  await page.route(/livekit\.(cloud|e2e\.invalid)/, () => {});
}

/**
 * No broadcast reaches the browser under test: the drawing of a concert goes
 * where the video would be. Nobody real is on camera.
 */
export async function showScene(page: Page) {
  const svg = readFileSync(
    path.join('src', 'assets', 'marketing', 'scenes', 'stage.svg'),
    'utf8',
  );
  const waiting = page.getByText(/^(Esperando transmisión|Waiting for)/);
  await waiting.waitFor();
  await waiting.evaluate((element, drawing) => {
    const still = document.createElement('img');
    still.src = `data:image/svg+xml,${encodeURIComponent(drawing)}`;
    still.alt = '';
    still.style.cssText =
      'position:absolute;inset:0;width:100%;height:100%;object-fit:cover';
    // The waiting text fills the area of the video.
    element.replaceChildren(still);
  }, svg);
}
