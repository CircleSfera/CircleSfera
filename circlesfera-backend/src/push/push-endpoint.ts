import * as https from 'node:https';
import * as net from 'node:net';
import { ValidateBy } from 'class-validator';
import * as webpush from 'web-push';
import { withTimeout } from '../common/media/ffmpeg-runner.js';
import { connectLookup } from '../common/utils/safe-media-fetcher.js';
import {
  isPrivateOrLocalHost,
  SsrfBlockedError,
  validateTargetUrl,
} from '../common/utils/ssrf.util.js';

// Several times the longest address a browser's push service gives, and short
// enough for the unique index that keeps them.
export const PUSH_ENDPOINT_MAX_BYTES = 2048;

/** How long a push service has to take a notice, its answer included. */
export const PUSH_TIME_LIMIT_MS = 10_000;

/**
 * Whether an address is written as that of a browser's push service: https
 * on its own port, to a name on the internet, with no user or password. Any
 * service is taken, whichever the browser. Where the name leads to is looked
 * at apart: when it is saved, and each time it is connected to.
 */
export function isPushEndpoint(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    Buffer.byteLength(value) > PUSH_ENDPOINT_MAX_BYTES ||
    !URL.canParse(value)
  ) {
    return false;
  }
  const url = new URL(value);
  return (
    url.protocol === 'https:' &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    net.isIP(url.hostname) === 0 &&
    !isPrivateOrLocalHost(url.hostname)
  );
}

export function IsPushEndpoint() {
  return ValidateBy({
    name: 'isPushEndpoint',
    validator: {
      validate: isPushEndpoint,
      defaultMessage: () => 'endpoint must be the address of a push service',
    },
  });
}

/** Whether the address leads, now, only to public hosts. */
export async function leadsToPublicHost(endpoint: string): Promise<boolean> {
  if (!isPushEndpoint(endpoint)) return false;
  try {
    await validateTargetUrl(endpoint, {
      requireHttps: true,
      allowedPorts: [443],
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * What may be written to a log of an address: its host. The rest lets whoever
 * has it address that browser.
 */
export function pushHost(endpoint: string): string {
  return URL.canParse(endpoint) ? new URL(endpoint).hostname : 'unknown';
}

/**
 * Sends a notice to a browser. Where the name leads to is checked as the
 * connection is made, so an answer that changed since it was saved is refused
 * too (SsrfBlockedError). A redirect is not followed: it is a failure.
 */
export async function sendToBrowser(
  subscription: webpush.PushSubscription,
  payload: string,
): Promise<void> {
  if (!isPushEndpoint(subscription.endpoint)) {
    throw new SsrfBlockedError('Not a push service', 'NOT_A_PUSH_SERVICE');
  }
  const agent = new https.Agent({ lookup: connectLookup() });
  try {
    await withTimeout(PUSH_TIME_LIMIT_MS, 'push_timeout', async () =>
      webpush.sendNotification(subscription, payload, { agent }),
    );
  } finally {
    // Whatever is still open once the time is up is closed.
    agent.destroy();
  }
}
