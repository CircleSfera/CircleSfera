import { createECDH, randomBytes } from 'node:crypto';
import * as dns from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as Sentry from '@sentry/nestjs';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { SsrfBlockedError } from '../common/utils/ssrf.util.js';
import {
  maySavePushEndpoint,
  PUSH_LOOKUP_LIMIT_MS,
  PUSH_TIME_LIMIT_MS,
  pushHost,
  sendToBrowser,
} from './push-endpoint.js';

// Names are answered here; the library that writes the request is the real one.
vi.mock('node:dns', async (actual) => {
  const real = await actual<typeof import('node:dns')>();
  return {
    ...real,
    lookup: vi.fn(),
    promises: { ...real.promises, lookup: vi.fn() },
  };
});

const ENDPOINT = 'https://push.example.com/a-secret';
const PUBLIC = { address: '93.184.215.14', family: 4 };
const PRIVATE = { address: '10.0.0.5', family: 4 };

const browser = createECDH('prime256v1');
const subscription = (endpoint = ENDPOINT) => ({
  endpoint,
  keys: {
    p256dh: browser.generateKeys().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
  },
});

describe('the address of a push service', () => {
  const connect = vi.spyOn(net.Socket.prototype, 'connect');

  const whenConnecting = (error: Error | null, ...records: object[]) =>
    vi
      .mocked(dns.lookup)
      .mockImplementation(((
        _host: string,
        _options: object,
        answer: (e: Error | null, a: object[]) => void,
      ) => answer(error, records)) as never);

  beforeEach(() => {
    vi.mocked(dns.lookup).mockReset();
    vi.mocked(dns.promises.lookup).mockReset();
    connect.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['is saved when it leads only to public hosts', [PUBLIC], true],
    ['is not saved when it leads to a private host', [PRIVATE], false],
    ['is not saved with a private host among others', [PUBLIC, PRIVATE], false],
    ['is saved when its name has no answer for now', [], true],
  ])('%s', async (_what, records, taken) => {
    vi.mocked(dns.promises.lookup).mockResolvedValue(records as never);
    await expect(maySavePushEndpoint(ENDPOINT)).resolves.toBe(taken);
  });

  it('is saved when its name fails to resolve for a moment', async () => {
    vi.mocked(dns.promises.lookup).mockRejectedValue(
      new Error('getaddrinfo EAI_AGAIN'),
    );
    await expect(maySavePushEndpoint(ENDPOINT)).resolves.toBe(true);
  });

  it('is saved, without more waiting, when its name takes too long to resolve', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.mocked(dns.promises.lookup).mockReturnValue(new Promise(() => {}));
    const told = vi.fn();
    void maySavePushEndpoint(ENDPOINT).then(told);
    await vi.advanceTimersByTimeAsync(PUSH_LOOKUP_LIMIT_MS);
    expect(told).toHaveBeenCalledWith(true);
  });

  it('is not looked for when it is not written as one', async () => {
    await expect(maySavePushEndpoint('https://10.0.0.5/a')).resolves.toBe(
      false,
    );
    expect(dns.promises.lookup).not.toHaveBeenCalled();
  });

  it('is told in a log by its host only', () => {
    expect(pushHost(ENDPOINT)).toBe('push.example.com');
    expect(pushHost('a-secret')).toBe('unknown');
  });

  it('is sent nothing while its name leads to a private host, and its subscription stands', async () => {
    whenConnecting(null, PUBLIC, PRIVATE);
    await expect(sendToBrowser(subscription(), '{}')).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );
    expect(dns.lookup).toHaveBeenCalledTimes(1);
  });

  it('does not stand, and is not connected to, when it is not written as one', async () => {
    for (const saved of [
      'https://10.0.0.5/a',
      'http://push.example.com/a',
      'https://push.example.com:8443/a',
    ]) {
      await expect(sendToBrowser(subscription(saved), '{}')).resolves.toBe(
        false,
      );
    }
    expect(connect).not.toHaveBeenCalled();
  });

  it('stands when its name cannot be resolved', async () => {
    whenConnecting(new Error('getaddrinfo EAI_AGAIN'));
    await expect(sendToBrowser(subscription(), '{}')).rejects.toThrow(
      'getaddrinfo EAI_AGAIN',
    );
  });

  it('is given up on, and its connection closed, after the time limit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sent = expect(sendToBrowser(subscription(), '{}')).rejects.toThrow(
      'push_timeout',
    );
    await vi.advanceTimersByTimeAsync(PUSH_TIME_LIMIT_MS);
    await sent;
    expect((connect.mock.contexts[0] as net.Socket).destroyed).toBe(true);
  });
});

describe('what a push service answers', () => {
  // The service, on this machine: the connection is made to it, with no TLS.
  const asked: { path?: string; headers: http.IncomingHttpHeaders }[] = [];
  let answer: http.RequestListener;
  const server = http.createServer((req, res) => {
    asked.push({ path: req.url, headers: req.headers });
    req.resume();
    answer(req, res);
  });
  const port = () => (server.address() as net.AddressInfo).port;
  let connection: { mockRestore: () => void };

  beforeAll(async () => {
    await new Promise<void>((ready) =>
      server.listen(0, '127.0.0.1', () => ready()),
    );
    connection = vi
      .spyOn(https.Agent.prototype, 'createConnection')
      .mockImplementation(() => net.connect(port(), '127.0.0.1'));
  });

  afterAll(async () => {
    connection.mockRestore();
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
  });

  beforeEach(() => {
    asked.length = 0;
  });

  const answering = (status: number, headers = {}) => {
    answer = (_req, res) => res.writeHead(status, headers).end('why');
  };

  it('is sent the notice encrypted, at its whole address', async () => {
    answering(201);
    await sendToBrowser(subscription(`${ENDPOINT}?a=1`), '{"title":"t"}');
    expect(asked).toHaveLength(1);
    expect(asked[0].path).toBe('/a-secret?a=1');
    expect(asked[0].headers).toMatchObject({
      host: 'push.example.com',
      ttl: expect.any(String),
      'content-encoding': 'aes128gcm',
    });
  });

  it.each([
    [201, true],
    [200, true],
    [404, false],
    [410, false],
  ])(
    'a %i tells whether the subscription stands: %s',
    async (status, stands) => {
      answering(status);
      await expect(sendToBrowser(subscription(), '{}')).resolves.toBe(stands);
    },
  );

  it.each([302, 403, 429, 500])('a %i is a failure', async (status) => {
    answering(status, { location: 'https://push.example.com/other' });
    await expect(sendToBrowser(subscription(), '{}')).rejects.toThrow(
      `status ${status}`,
    );
    // A redirect is not followed.
    expect(asked).toHaveLength(1);
  });

  it.each([
    [201, true],
    [410, false],
  ])(
    'an answer (%i) that never ends is not read, and its connection is closed',
    async (status, stands) => {
      let closed: Promise<unknown> | undefined;
      answer = (_req, res) => {
        closed = new Promise((resolve) => res.on('close', resolve));
        const chunk = Buffer.alloc(64 * 1024);
        const more = () => {
          while (!res.destroyed && res.write(chunk));
        };
        res.writeHead(status).on('drain', more);
        more();
      };
      await expect(sendToBrowser(subscription(), '{}')).resolves.toBe(stands);
      await closed;
    },
  );

  it('is asked with nothing of its address noted by the error tracker', async () => {
    const noted: unknown[] = [];
    Sentry.init({
      dsn: 'https://public@tracker.example.com/1',
      transport: () => ({
        send: async (envelope) => {
          noted.push(envelope);
          return {};
        },
        flush: async () => true,
      }),
      tracesSampleRate: 1,
      defaultIntegrations: false,
      // Not what the service on this machine receives.
      integrations: [
        Sentry.httpIntegration({ disableIncomingRequestSpans: true }),
      ],
      beforeBreadcrumb: (breadcrumb) => {
        noted.push(breadcrumb);
        return breadcrumb;
      },
    });
    answering(201);
    await Sentry.startSpan({ name: 'work' }, async () => {
      await sendToBrowser(subscription(), '{}');
      // Any other request is noted.
      await new Promise((ended) =>
        http.get(`http://127.0.0.1:${port()}/other`, (res) =>
          res.resume().on('end', ended),
        ),
      );
    });
    await Sentry.close();

    const all = JSON.stringify(noted);
    expect(noted).toContainEqual(expect.objectContaining({ category: 'http' }));
    expect(all.match(/\/other/g)?.length).toBeGreaterThan(1);
    expect(all).not.toContain('a-secret');
    expect(asked[0].headers).not.toHaveProperty('sentry-trace');
  });
});
