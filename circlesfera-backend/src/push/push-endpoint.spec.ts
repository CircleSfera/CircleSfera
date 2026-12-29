import { createECDH, randomBytes } from 'node:crypto';
import * as dns from 'node:dns';
import * as net from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SsrfBlockedError } from '../common/utils/ssrf.util.js';
import {
  leadsToPublicHost,
  PUSH_TIME_LIMIT_MS,
  pushHost,
  sendToBrowser,
} from './push-endpoint.js';

// Names are answered here; the library that sends is the real one.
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
    ['only public hosts', [PUBLIC], true],
    ['a private host', [PRIVATE], false],
    ['a public host and a private one', [PUBLIC, PRIVATE], false],
    ['nothing', [], false],
  ])('leads to %s', async (_what, records, taken) => {
    vi.mocked(dns.promises.lookup).mockResolvedValue(records as never);
    await expect(leadsToPublicHost(ENDPOINT)).resolves.toBe(taken);
  });

  it('is not looked for when it is not written as one', async () => {
    await expect(leadsToPublicHost('https://10.0.0.5/a')).resolves.toBe(false);
    expect(dns.promises.lookup).not.toHaveBeenCalled();
  });

  it('is told in a log by its host only', () => {
    expect(pushHost(ENDPOINT)).toBe('push.example.com');
    expect(pushHost('a-secret')).toBe('unknown');
  });

  it('is refused as the connection is made when its name leads to a private host by then', async () => {
    whenConnecting(null, PUBLIC, PRIVATE);
    await expect(sendToBrowser(subscription(), '{}')).rejects.toBeInstanceOf(
      SsrfBlockedError,
    );
    expect(dns.lookup).toHaveBeenCalledTimes(1);
  });

  it('is not connected to when it was saved in a form no longer taken', async () => {
    for (const saved of [
      'https://10.0.0.5/a',
      'http://push.example.com/a',
      'https://push.example.com:8443/a',
    ]) {
      await expect(
        sendToBrowser(subscription(saved), '{}'),
      ).rejects.toBeInstanceOf(SsrfBlockedError);
    }
    expect(connect).not.toHaveBeenCalled();
  });

  it('is not taken for a private one when its name cannot be resolved', async () => {
    whenConnecting(new Error('getaddrinfo EAI_AGAIN'));
    const failure = await sendToBrowser(subscription(), '{}').catch((e) => e);
    expect(failure.message).toBe('getaddrinfo EAI_AGAIN');
    expect(failure).not.toBeInstanceOf(SsrfBlockedError);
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
