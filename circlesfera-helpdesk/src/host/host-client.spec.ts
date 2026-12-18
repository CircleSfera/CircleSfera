import { createServer, type Server } from 'node:http';
import { Logger } from '@nestjs/common';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  HOST_CALL_TIMEOUT_MS,
  HOST_RESPONSE_MAX_BYTES,
  HostClient,
  type HostEndpoint,
  HostUnavailableError,
} from './host-client.js';
import { verifyHostSignature } from './host-signature.js';

const endpoint: HostEndpoint = {
  organization: 'acme',
  baseUrl: 'https://host.example.test/helpdesk',
  secrets: ['the-signing-secret-of-acme'],
};
const SECRET = 'the-signing-secret-of-acme';
const NOW_MS = 1_797_580_800_000;
const PAYLOAD = { requesterRef: 'user-1', note: 'personal words' };

type FetchArgs = [string, RequestInit];

/** A fetch that answers with what `answer` gives, and keeps every call. */
function fakeFetch(
  answer: (init: RequestInit) => Response | Promise<Response>,
) {
  return vi.fn(async (_url: string, init: RequestInit) => answer(init));
}

/** A fetch that never answers, until its signal gives up. */
function hangingFetch() {
  return fakeFetch(
    (init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(init.signal?.reason),
        );
      }),
  );
}

/** Takes what the host answered, as a contract that wants an object does. */
function readObject(answer: unknown) {
  return typeof answer === 'object' && answer !== null ? answer : undefined;
}

function json(value: unknown, init?: ResponseInit) {
  return new Response(JSON.stringify(value), init);
}

describe('the client of a host', () => {
  let warnings: string[];

  function client(fetch: ReturnType<typeof fakeFetch>, timeoutMs?: number) {
    warnings = [];
    return new HostClient({
      fetch: fetch as unknown as typeof globalThis.fetch,
      now: () => NOW_MS,
      timeoutMs,
      warn: (line) => warnings.push(line),
    });
  }

  async function failureOf(call: Promise<unknown>) {
    const error = await call.then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(HostUnavailableError);
    return error as HostUnavailableError;
  }

  it('waits 3 seconds and reads 1 MiB at most', () => {
    expect(HOST_CALL_TIMEOUT_MS).toBe(3_000);
    expect(HOST_RESPONSE_MAX_BYTES).toBe(1024 * 1024);
  });

  it('posts the JSON body to the contract under the base URL, signed for the organization', async () => {
    const fetch = fakeFetch(() => json({ ok: true }));

    const answer = await client(fetch).call(
      endpoint,
      'service-level/level-of',
      PAYLOAD,
      readObject,
    );

    expect(answer).toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as FetchArgs;
    expect(url).toBe(
      'https://host.example.test/helpdesk/service-level/level-of',
    );
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const body = init.body as string;
    expect(body).toBe(JSON.stringify(PAYLOAD));
    const headers = init.headers as Record<string, string>;
    expect(headers['content-type']).toBe('application/json');
    expect(headers['X-Helpdesk-Organization']).toBe('acme');
    const signature = headers['X-Helpdesk-Signature'];
    expect(signature).toMatch(/^t=1797580800,n=[0-9a-f]{32},v1=[0-9a-f]{64}$/);
    // The host verifies it with the secret, over the organization, the
    // contract and the exact body sent.
    const signed = {
      organization: 'acme',
      contract: 'service-level/level-of',
      body,
    };
    expect(verifyHostSignature(SECRET, signature, signed, NOW_MS / 1000)).toBe(
      true,
    );
    expect(
      verifyHostSignature('another-secret', signature, signed, NOW_MS / 1000),
    ).toBe(false);
    expect(
      verifyHostSignature(
        SECRET,
        signature,
        { ...signed, contract: 'account-card' },
        NOW_MS / 1000,
      ),
    ).toBe(false);
    expect(warnings).toEqual([]);
  });

  it('signs with each secret it is given, the current one first', async () => {
    const fetch = fakeFetch(() => json({ ok: true }));

    await client(fetch).call(
      { ...endpoint, secrets: [SECRET, 'the-previous-secret'] },
      'account-card',
      PAYLOAD,
      readObject,
    );

    const [, init] = fetch.mock.calls[0] as FetchArgs;
    const signature = (init.headers as Record<string, string>)[
      'X-Helpdesk-Signature'
    ];
    expect(signature).toMatch(
      /^t=1797580800,n=[0-9a-f]{32},v1=[0-9a-f]{64},v1=[0-9a-f]{64}$/,
    );
    const signed = {
      organization: 'acme',
      contract: 'account-card',
      body: init.body as string,
    };
    for (const secret of [SECRET, 'the-previous-secret']) {
      expect(
        verifyHostSignature(secret, signature, signed, NOW_MS / 1000),
      ).toBe(true);
    }
  });

  it('signs each call over a new nonce, so two calls alike in the same second differ', async () => {
    const fetch = fakeFetch(() => json({ ok: true }));
    const host = client(fetch);

    await host.call(endpoint, 'account-card', PAYLOAD, readObject);
    await host.call(endpoint, 'account-card', PAYLOAD, readObject);
    await host.notify(endpoint, 'account-card', PAYLOAD);
    await host.notify(endpoint, 'account-card', PAYLOAD);

    const nonces = fetch.mock.calls.map(([, init]) => {
      const signature = (
        (init as RequestInit).headers as Record<string, string>
      )['X-Helpdesk-Signature'];
      return /^t=1797580800,n=([0-9a-f]{32}),/.exec(signature)?.[1];
    });
    expect(nonces).toHaveLength(4);
    expect(nonces.every((nonce) => nonce !== undefined)).toBe(true);
    expect(new Set(nonces).size).toBe(4);
  });

  it.each([
    ['a server error', 500],
    ['a missing endpoint', 404],
    ['a refusal', 401],
    ['a redirect it was handed', 302],
  ])('fails on %s', async (_label, status) => {
    const fetch = fakeFetch(() => json({ ok: true }, { status }));

    const error = await failureOf(
      client(fetch).call(endpoint, 'account-card', PAYLOAD, readObject),
    );

    expect(error.reason).toBe('status');
    expect(error.contract).toBe('account-card');
  });

  it('fails on an error without a body', async () => {
    const fetch = fakeFetch(() => new Response(null, { status: 503 }));

    const error = await failureOf(
      client(fetch).call(endpoint, 'account-card', PAYLOAD, readObject),
    );

    expect(error.reason).toBe('status');
  });

  it('fails when the host does not answer in time', async () => {
    const error = await failureOf(
      client(hangingFetch(), 20).call(
        endpoint,
        'account-card',
        PAYLOAD,
        readObject,
      ),
    );

    expect(error.reason).toBe('timeout');
  });

  it('fails when the answer stops arriving before its end', async () => {
    // The headers come at once, the body never ends: the time to read it
    // counts too.
    const fetch = fakeFetch((init) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"card":'));
          init.signal?.addEventListener('abort', () =>
            controller.error(init.signal?.reason),
          );
        },
      });
      return new Response(body);
    });

    const error = await failureOf(
      client(fetch, 20).call(endpoint, 'account-card', PAYLOAD, readObject),
    );

    expect(error.reason).toBe('timeout');
  });

  it('fails when the host cannot be reached', async () => {
    const fetch = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });

    const error = await failureOf(
      client(fetch).call(endpoint, 'account-card', PAYLOAD, readObject),
    );

    expect(error.reason).toBe('network');
  });

  it.each([
    ['text', 'not json'],
    ['nothing', ''],
    ['cut JSON', '{"card":'],
  ])('fails on an answer of %s', async (_label, text) => {
    const fetch = fakeFetch(() => new Response(text));

    const error = await failureOf(
      client(fetch).call(endpoint, 'account-card', PAYLOAD, readObject),
    );

    expect(error.reason).toBe('invalid-json');
  });

  it('fails on a 2xx without a body', async () => {
    const fetch = fakeFetch(() => new Response(null, { status: 200 }));

    const error = await failureOf(
      client(fetch).call(endpoint, 'account-card', PAYLOAD, readObject),
    );

    expect(error.reason).toBe('invalid-json');
  });

  it('fails on an answer the contract does not take, or that breaks its reader', async () => {
    const fetch = fakeFetch(() => json(['a list']));
    const host = client(fetch);

    const refused = await failureOf(
      host.call(endpoint, 'account-card', PAYLOAD, (answer) =>
        Array.isArray(answer) ? undefined : answer,
      ),
    );
    const broken = await failureOf(
      host.call(endpoint, 'account-card', PAYLOAD, () => {
        throw new Error('a reader that throws');
      }),
    );

    expect(refused.reason).toBe('invalid-response');
    expect(broken.reason).toBe('invalid-response');
  });

  it('fails on an answer larger than 1 MiB, whatever its length says', async () => {
    const big = `"${'x'.repeat(HOST_RESPONSE_MAX_BYTES)}"`;
    const declared = fakeFetch(
      () =>
        new Response('{}', {
          headers: { 'content-length': String(HOST_RESPONSE_MAX_BYTES + 1) },
        }),
    );
    // Sent in pieces, with no length: refused once the pieces pass the cap.
    const streamed = fakeFetch(() => {
      const piece = new TextEncoder().encode(big.slice(0, 64 * 1024));
      let sent = 0;
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            sent += piece.byteLength;
            controller.enqueue(piece);
            if (sent > 4 * HOST_RESPONSE_MAX_BYTES) controller.close();
          },
        }),
      );
    });

    for (const fetch of [declared, streamed]) {
      const error = await failureOf(
        client(fetch).call(endpoint, 'account-card', PAYLOAD, readObject),
      );
      expect(error.reason).toBe('too-large');
    }
  });

  it('reads an answer of exactly 1 MiB', async () => {
    const text = `"${'x'.repeat(HOST_RESPONSE_MAX_BYTES - 2)}"`;
    const fetch = fakeFetch(() => new Response(text));

    const answer = await client(fetch).call(
      endpoint,
      'account-card',
      PAYLOAD,
      (value) => value,
    );

    expect(answer).toHaveLength(HOST_RESPONSE_MAX_BYTES - 2);
  });

  describe('sending a notice', () => {
    /** A body that the test watches: dropped or not. */
    function watchedBody(source: UnderlyingDefaultSource<Uint8Array>) {
      const seen = { cancelled: false };
      const body = new ReadableStream<Uint8Array>({
        ...source,
        cancel(reason) {
          seen.cancelled = true;
          return source.cancel?.(reason);
        },
      });
      return { body, seen };
    }

    it('takes a 2xx without reading its body, however large, and drops it', async () => {
      const piece = new Uint8Array(64 * 1024);
      const { body, seen } = watchedBody({
        // Endless: read to its end, it would pass any cap.
        pull(controller) {
          controller.enqueue(piece);
        },
      });
      const fetch = fakeFetch(() => new Response(body));

      await expect(
        client(fetch).notify(endpoint, 'staff-action-log/record', PAYLOAD),
      ).resolves.toBeUndefined();

      await vi.waitFor(() => expect(seen.cancelled).toBe(true));
      expect(warnings).toEqual([]);
    });

    it('takes a 2xx whose body never comes: the time it has is for the status', async () => {
      const { body, seen } = watchedBody({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"ok":'));
        },
      });
      const fetch = fakeFetch(() => new Response(body));
      const host = client(fetch, 20);

      await host.notify(endpoint, 'staff-action-log/record', PAYLOAD);
      // Past the time the call had: nothing is failed after it was taken.
      await new Promise((resolve) => setTimeout(resolve, 40));

      expect(seen.cancelled).toBe(true);
      expect(warnings).toEqual([]);
    });

    it('takes a 2xx whose body cannot be dropped', async () => {
      const { body } = watchedBody({
        cancel() {
          throw new Error('cannot drop');
        },
      });
      const fetch = fakeFetch(() => new Response(body));

      await expect(
        client(fetch).notify(endpoint, 'staff-action-log/record', PAYLOAD),
      ).resolves.toBeUndefined();
      expect(warnings).toEqual([]);
    });

    it('fails on a non-2xx, or on no status in time', async () => {
      const refused = await failureOf(
        client(fakeFetch(() => json({}, { status: 503 }))).notify(
          endpoint,
          'staff-action-log/record',
          PAYLOAD,
        ),
      );
      const late = await failureOf(
        client(hangingFetch(), 20).notify(
          endpoint,
          'staff-action-log/record',
          PAYLOAD,
        ),
      );

      expect(refused.reason).toBe('status');
      expect(late.reason).toBe('timeout');
      expect(warnings).toEqual([
        'Host call staff-action-log/record for organization acme failed: timeout',
      ]);
    });
  });

  it('logs a failure with the contract, the organization and the reason only', async () => {
    const fetch = fakeFetch(() =>
      json({ secret: 'host-side detail' }, { status: 500 }),
    );

    await failureOf(
      client(fetch).call(endpoint, 'account-card', PAYLOAD, readObject),
    );

    expect(warnings).toEqual([
      'Host call account-card for organization acme failed: status',
    ]);
    const logged = warnings.join('\n');
    expect(logged).not.toContain(SECRET);
    expect(logged).not.toContain('user-1');
    expect(logged).not.toContain('personal words');
    expect(logged).not.toContain('host-side detail');
    expect(logged).not.toContain(endpoint.baseUrl);
  });

  it('gives an agent a message that names nothing of the call', () => {
    const error = new HostUnavailableError('handover/open', 'timeout');

    expect(error.name).toBe('HostUnavailableError');
    expect(error.message).toBe(
      'The product this Help Desk serves did not answer. Try again in a moment.',
    );
  });
});

describe('the client of a host, over a real connection', () => {
  let server: Server;
  let origin: string;
  const hits: string[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      hits.push(request.url as string);
      if (request.url === '/helpdesk/account-card') {
        response.writeHead(302, { location: `${origin}/elsewhere` });
        response.end();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"card":null}');
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('the test server has no port');
    }
    origin = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('refuses a redirect and never follows it, with the defaults: the real fetch and clock, and the logger', async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const host = new HostClient();

    const error = await host
      .call(
        { ...endpoint, baseUrl: `${origin}/helpdesk` },
        'account-card',
        PAYLOAD,
        readObject,
      )
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HostUnavailableError);
    expect(hits).toEqual(['/helpdesk/account-card']);
    expect(warn).toHaveBeenCalledWith(
      'Host call account-card for organization acme failed: network',
    );
  });
});
