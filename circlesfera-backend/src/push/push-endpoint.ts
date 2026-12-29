import * as https from 'node:https';
import * as net from 'node:net';
import * as Sentry from '@sentry/nestjs';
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

/** How long a push service has to take a notice. */
export const PUSH_TIME_LIMIT_MS = 10_000;

/** How long is waited to know where a name leads when it is saved. */
export const PUSH_LOOKUP_LIMIT_MS = 2_000;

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

/**
 * Whether an address may be saved: written as that of a push service, and
 * not known to lead to a private host. One whose name is not resolved, or not
 * in time, is taken: that may pass, and connecting looks at it again.
 */
export async function maySavePushEndpoint(endpoint: string): Promise<boolean> {
  if (!isPushEndpoint(endpoint)) return false;
  try {
    await withTimeout(PUSH_LOOKUP_LIMIT_MS, 'lookup_timeout', () =>
      validateTargetUrl(endpoint, { requireHttps: true, allowedPorts: [443] }),
    );
    return true;
  } catch (error) {
    return !(
      error instanceof SsrfBlockedError &&
      error.reason === 'PRIVATE_IP_RESOLVED'
    );
  }
}

/**
 * What may be written to a log of an address: its host. The rest lets whoever
 * has it address that browser.
 */
export function pushHost(endpoint: string): string {
  return URL.canParse(endpoint) ? new URL(endpoint).hostname : 'unknown';
}

// The status a push service answers. That is all that is used of its answer:
// the rest is left unread, whatever its size. The error tracker notes nothing
// of the request, as the path of its address is what must stay secret.
function post(
  { endpoint, method, headers, body }: webpush.RequestDetails,
  agent: https.Agent,
): Promise<number> {
  return Sentry.suppressTracing(
    () =>
      new Promise((resolve, reject) => {
        https
          .request(endpoint, { method, headers, agent }, (response) =>
            resolve(response.statusCode ?? 0),
          )
          .on('error', reject)
          .end(body);
      }),
  );
}

/**
 * Sends a notice to a browser, and answers whether its subscription still
 * stands: it does not once the push service says it is gone, or when its
 * address is not written as that of a push service. Any other failure is
 * thrown, a redirect (never followed) included.
 *
 * Where the name leads to is checked as the connection is made: nothing is
 * sent to a private host. That is a failure like the others, as the resolver
 * may be the one that is wrong for a moment.
 */
export async function sendToBrowser(
  subscription: webpush.PushSubscription,
  payload: string,
): Promise<boolean> {
  if (!isPushEndpoint(subscription.endpoint)) return false;
  const agent = new https.Agent({ lookup: connectLookup() });
  try {
    const status = await withTimeout(
      PUSH_TIME_LIMIT_MS,
      'push_timeout',
      async () =>
        post(webpush.generateRequestDetails(subscription, payload), agent),
    );
    if (status === 404 || status === 410) return false;
    if (status < 200 || status > 299) throw new Error(`status ${status}`);
    return true;
  } finally {
    // The connection is closed, with whatever is still to be read.
    agent.destroy();
  }
}
