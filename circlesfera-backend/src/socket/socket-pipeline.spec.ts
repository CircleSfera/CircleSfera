import type { AddressInfo } from 'node:net';
import { type INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { APP_GUARD, APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import * as Sentry from '@sentry/nestjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_VALIDATION_OPTIONS } from '../common/config/validation.config.js';
import { RequestThrottlerGuard } from '../common/guards/request-throttler.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WebrtcSignalingService } from '../webrtc/webrtc-signaling.service.js';
import { AppGateway } from './app.gateway.js';
import { ChatRealtimeService } from './services/chat-realtime.service.js';
import { LiveRealtimeService } from './services/live-realtime.service.js';
import { SocketAuthService } from './services/socket-auth.service.js';
import { SocketPresenceService } from './services/socket-presence.service.js';
import { SOCKET_BURST } from './socket-allowance.interceptor.js';
import { SOCKET_ERROR_LINES_PER_MINUTE } from './socket-errors.filter.js';

vi.mock('@sentry/nestjs', async (original) => ({
  ...(await original<typeof import('@sentry/nestjs')>()),
  captureException: vi.fn(),
}));

// The gateway behind everything a message goes through before it: the limit
// of requests, the allowance of the account, the validation and the filter of
// errors, over a real socket. The other tests of the gateway call its
// handlers directly.
const events = 'events';

/** The few words of the Socket.IO protocol a client needs. */
async function connect(port: number, account: string) {
  const socket = new WebSocket(
    `ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`,
  );
  const received: Array<[string, unknown]> = [];
  await new Promise<void>((joined, failed) => {
    socket.onerror = () => failed(new Error('no connection'));
    socket.onmessage = ({ data }) => {
      const text = String(data);
      if (text.startsWith('0')) {
        socket.send(`40/${events},${JSON.stringify({ account })}`);
      } else if (text === '2') {
        socket.send('3');
      } else if (text.startsWith(`40/${events},`)) {
        joined();
      } else if (text.startsWith(`42/${events},`)) {
        received.push(JSON.parse(text.slice(`42/${events},`.length)));
      }
    };
  });
  return {
    received,
    names: () =>
      received.map(([name]) => name).filter((n) => n !== 'user_status'),
    errors: () => received.filter(([name]) => name === 'exception'),
    emit: (name: string, ...data: unknown[]) =>
      socket.send(`42/${events},${JSON.stringify([name, ...data])}`),
    raw: (name: string, json: string) =>
      socket.send(`42/${events},["${name}",${json}]`),
    close: () => socket.close(),
  };
}

describe('a realtime message, over a real socket', () => {
  let app: INestApplication;
  let port: number;
  let clients: Array<{ close: () => void }>;
  let authorizeSignal: ReturnType<typeof vi.spyOn>;
  let hangUp: ReturnType<typeof vi.spyOn>;
  const getChatAuthor = vi.fn();
  // What the server waits for before it knows an account.
  const arrivalOf = new Map<string, Promise<void>>();
  // What the database takes to say that a call may be placed.
  let allowing: Promise<void> | undefined;
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;

  const join = async (account: string) => {
    const client = await connect(port, account);
    clients.push(client);
    // The handshake is answered before the account is known.
    await vi.waitFor(() =>
      expect(client.received.map(([name]) => name)).toContain('user_status'),
    );
    return client;
  };
  const warned = () =>
    (warn.mock.calls as unknown[][]).map(([line]) => String(line));
  const settle = () => new Promise((done) => setTimeout(done, 150));

  beforeEach(async () => {
    clients = [];
    arrivalOf.clear();
    allowing = undefined;
    vi.clearAllMocks();
    warn = vi.spyOn(Logger.prototype, 'warn').mockReturnValue();
    error = vi.spyOn(Logger.prototype, 'error').mockReturnValue();
    vi.spyOn(Logger.prototype, 'log').mockReturnValue();
    const calls = WebrtcSignalingService.prototype;
    authorizeSignal = vi.spyOn(calls, 'authorizeSignal');
    hangUp = vi.spyOn(calls, 'authorizeAndEndCall');
    getChatAuthor.mockImplementation(async (id: string) => ({
      id,
      username: `${id}_name`,
      avatar: null,
    }));
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 5 }])],
      providers: [
        AppGateway,
        {
          provide: SocketAuthService,
          useValue: {
            authenticate: async (client: {
              handshake: { auth: { account: string } };
            }) => {
              const { account } = client.handshake.auth;
              await arrivalOf.get(account);
              if (account === 'nobody') throw new Error('no session');
              return {
                user: { sub: account, profileId: account },
                conversationIds: new Set(),
              };
            },
          },
        },
        {
          provide: SocketPresenceService,
          useValue: {
            getFollowPresenceRooms: async () => [],
            setUserOnline: async () => undefined,
            setUserOffline: async () => ({ lastSeenAt: new Date() }),
          },
        },
        { provide: ChatRealtimeService, useValue: {} },
        WebrtcSignalingService,
        {
          provide: PrismaService,
          useValue: {
            block: { findFirst: async () => null },
            conversation: {
              findFirst: async () => {
                await allowing;
                return { id: 'c1' };
              },
            },
            profile: {
              findUnique: async ({ where }: { where: { id: string } }) => ({
                id: where.id,
                username: `${where.id}_name`,
                fullName: null,
                avatar: null,
              }),
            },
          },
        },
        {
          provide: LiveRealtimeService,
          useValue: {
            canEnterRoom: async () => true,
            incrementViewerCount: async () => 1,
            decrementViewerCount: async () => 0,
            getChatAuthor,
          },
        },
        {
          provide: APP_PIPE,
          useValue: new ValidationPipe(APP_VALIDATION_OPTIONS),
        },
        { provide: APP_GUARD, useClass: RequestThrottlerGuard },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    port = (app.getHttpServer().address() as AddressInfo).port;
  });

  afterEach(async () => {
    for (const client of clients) client.close();
    await app.close();
    vi.restoreAllMocks();
  });

  const signal = { targetId: 'bea', signal: { type: 'offer', sdp: 'v=0' } };

  it('reaches everyone in a live, as the Profile that writes', async () => {
    const [ana, bea] = [await join('ana'), await join('bea')];
    ana.emit('live:join', { streamId: 's1' });
    bea.emit('live:join', { streamId: 's1' });
    await settle();

    ana.emit('live:chat', { streamId: 's1', message: 'Hola' });
    ana.emit('live:ask_question', {
      streamId: 's1',
      question: '¿Qué cámara?',
      username: 'someone_else',
      avatar: 'https://elsewhere.test/a.jpg',
    });

    await vi.waitFor(() => {
      const got = Object.fromEntries(bea.received);
      expect(got['live:chat_message']).toMatchObject({
        message: 'Hola',
        profile: { username: 'ana_name' },
      });
      // Never by the name and picture the app sends.
      expect(got['live:question_asked']).toMatchObject({
        question: '¿Qué cámara?',
        username: 'ana_name',
        avatar: null,
      });
    });
    expect([...ana.errors(), ...bea.errors()]).toEqual([]);
  });

  it('is not counted against the limit of requests, which has no address to tell people apart', async () => {
    const ana = await join('ana');

    // More than the limit of requests: starting a call sends as many.
    for (let at = 0; at < 40; at += 1) ana.emit('call:signal', signal);

    await vi.waitFor(() => expect(authorizeSignal).toHaveBeenCalledTimes(40));
    expect(ana.errors()).toEqual([]);
  });

  it('is dropped past the allowance of its account, on all its connections, and of no one else', async () => {
    const [ana, again, bea] = [
      await join('ana'),
      await join('ana'),
      await join('bea'),
    ];

    for (let at = 0; at < SOCKET_BURST * 2; at += 1) {
      (at % 2 ? ana : again).emit('call:signal', signal);
    }
    await vi.waitFor(() =>
      expect(authorizeSignal.mock.calls.length).toBeGreaterThanOrEqual(
        SOCKET_BURST,
      ),
    );
    await settle();
    // What the time it takes gives back is a handful.
    expect(authorizeSignal.mock.calls.length).toBeLessThan(SOCKET_BURST * 1.5);
    expect(warned().filter((line) => line.includes('too fast'))).toHaveLength(
      1,
    );

    // With nothing left, a call that is over can still be ended.
    ana.emit('call:hangup', { targetId: 'bea' });
    await vi.waitFor(() => expect(hangUp).toHaveBeenCalledTimes(1));

    authorizeSignal.mockClear();
    bea.emit('call:signal', { ...signal, targetId: 'ana' });
    await vi.waitFor(() => expect(authorizeSignal).toHaveBeenCalledTimes(1));
  });

  it('waits for the account of a connection that has just been made', async () => {
    let known!: () => void;
    arrivalOf.set('ana', new Promise((done) => (known = done)));
    const ana = await connect(port, 'ana');
    clients.push(ana);

    // As the app does on connecting: it does not wait to be recognised.
    ana.emit('live:join', { streamId: 's1' });
    await settle();
    expect(ana.received).toEqual([]);

    known();
    await vi.waitFor(() =>
      expect(ana.received.map(([name]) => name)).toContain(
        'live:viewer_count_update',
      ),
    );
    ana.emit('live:chat', { streamId: 's1', message: 'Hola' });
    await vi.waitFor(() =>
      expect(ana.received.map(([name]) => name)).toContain('live:chat_message'),
    );
  });

  it('does nothing when the account of its connection is not found', async () => {
    let refused!: () => void;
    arrivalOf.set('nobody', new Promise((done) => (refused = done)));
    const nobody = await connect(port, 'nobody');
    clients.push(nobody);
    nobody.emit('call:signal', signal);
    await settle();

    refused();
    await settle();
    expect(authorizeSignal).not.toHaveBeenCalled();
  });

  it('leaves the failures of the server their own lines, however many are wrong', async () => {
    getChatAuthor.mockRejectedValue(new Error('database down'));
    const ana = await join('ana');
    ana.emit('live:join', { streamId: 's1' });
    await settle();

    const deep = '['.repeat(20_000) + ']'.repeat(20_000);
    ana.raw('call:signal', `{"targetId":"bea","signal":${deep}}`);
    for (let at = 0; at < SOCKET_ERROR_LINES_PER_MINUTE + 10; at += 1) {
      ana.emit('typing_start');
    }
    await vi.waitFor(() =>
      expect(ana.errors().length).toBe(SOCKET_ERROR_LINES_PER_MINUTE + 11),
    );
    expect(warned()).toHaveLength(SOCKET_ERROR_LINES_PER_MINUTE);
    expect(warned()[0]).toBe('Refused "call:signal": nested too deep');
    expect(Sentry.captureException).not.toHaveBeenCalled();

    ana.emit('live:chat', { streamId: 's1', message: 'Hola' });
    await vi.waitFor(() =>
      expect(Sentry.captureException).toHaveBeenCalledTimes(1),
    );
  });

  it('is refused and logged when it is wrong, with nothing the client wrote', async () => {
    const ana = await join('ana');

    ana.emit('typing_start');
    ana.emit('live:chat', { streamId: 's1', 'a private thing': 1 });

    await vi.waitFor(() => expect(ana.errors()).toHaveLength(2));
    const lines = warned().join('\n');
    expect(lines).toContain('"typing_start"');
    expect(lines).toContain('a field it does not have');
    expect(lines).not.toContain('a private thing');
    expect(Sentry.captureException).not.toHaveBeenCalled();
  });

  it('fills neither the log nor the error tracker, however often it fails', async () => {
    getChatAuthor.mockRejectedValue(new Error('database down'));
    const ana = await join('ana');
    ana.emit('live:join', { streamId: 's1' });
    await settle();

    for (let at = 0; at < SOCKET_BURST - 10; at += 1) {
      ana.emit('live:chat', { streamId: 's1', message: 'Hola' });
    }

    await vi.waitFor(() => expect(ana.errors().length).toBe(SOCKET_BURST - 10));
    expect(Sentry.captureException).toHaveBeenCalledTimes(
      SOCKET_ERROR_LINES_PER_MINUTE,
    );
    expect(error).toHaveBeenCalledTimes(SOCKET_ERROR_LINES_PER_MINUTE);
  });

  it('does not ring when the caller hangs up before the call is allowed, and rings for the next one', async () => {
    const [ana, bea, cris] = [
      await join('ana'),
      await join('bea'),
      await join('cris'),
    ];
    let allow!: () => void;
    allowing = new Promise((done) => {
      allow = done;
    });
    ana.emit('call:invite', { recipientId: 'bea', type: 'audio' });
    ana.emit('call:hangup', { targetId: 'bea' });
    await settle();
    allow();
    await settle();
    expect(bea.names()).toEqual([]);

    // Neither is left busy.
    ana.emit('call:invite', { recipientId: 'cris', type: 'audio' });
    await vi.waitFor(() => expect(cris.names()).toEqual(['call:incoming']));
    expect(ana.names()).toEqual([]);
  });

  it('rings for one person though another is hung up on while the call is allowed', async () => {
    const [ana, bea] = [await join('ana'), await join('bea')];
    let allow!: () => void;
    allowing = new Promise((done) => {
      allow = done;
    });
    ana.emit('call:invite', { recipientId: 'bea', type: 'audio' });
    ana.emit('call:hangup', { targetId: 'cris' });
    await settle();
    allow();
    await vi.waitFor(() => expect(bea.names()).toEqual(['call:incoming']));
  });

  // Ana calls from one of her two devices; Bea is called on both of hers.
  describe('in a call', () => {
    type Device = Awaited<ReturnType<typeof join>>;
    let ana: Device;
    let anaToo: Device;
    let bea: Device;
    let beaToo: Device;
    const offer = { type: 'offer', sdp: 'v=0' };
    const everyone = () =>
      [ana, anaToo, bea, beaToo].map((device) => device.names());

    beforeEach(async () => {
      ana = await join('ana');
      anaToo = await join('ana');
      bea = await join('bea');
      beaToo = await join('bea');
      ana.emit('call:invite', { recipientId: 'bea', type: 'video' });
      await vi.waitFor(() =>
        expect(everyone()).toEqual([
          [],
          [],
          ['call:incoming'],
          ['call:incoming'],
        ]),
      );
    });

    const answer = async () => {
      bea.emit('call:accept', { callerId: 'ana' });
      await vi.waitFor(() =>
        expect(everyone()).toEqual([
          ['call:accepted'],
          [],
          ['call:incoming'],
          // It stops ringing.
          ['call:incoming', 'call:ended'],
        ]),
      );
    };

    it('opens no microphone or camera before the person answers', async () => {
      // An app made to do it, as the real one waits.
      ana.emit('call:signal', { targetId: 'bea', signal: offer });
      anaToo.emit('call:signal', { targetId: 'bea', signal: offer });
      beaToo.emit('call:signal', { targetId: 'ana', signal: offer });
      await settle();

      expect(authorizeSignal).toHaveBeenCalledTimes(3);
      expect(everyone().flat()).not.toContain('call:signal');
    });

    it('joins the device that calls and the one that answers, and no other', async () => {
      await answer();

      ana.emit('call:signal', { targetId: 'bea', signal: offer });
      await vi.waitFor(() =>
        expect(bea.received.at(-1)).toEqual([
          'call:signal',
          { signal: offer, fromId: 'ana' },
        ]),
      );
      bea.emit('call:signal', { targetId: 'ana', signal: { type: 'answer' } });
      await vi.waitFor(() => expect(ana.names()).toContain('call:signal'));

      // The other devices neither receive nor send.
      beaToo.emit('call:signal', { targetId: 'ana', signal: offer });
      anaToo.emit('call:hangup', { targetId: 'bea' });
      await settle();
      expect(everyone()).toEqual([
        ['call:accepted', 'call:signal'],
        [],
        ['call:incoming', 'call:signal'],
        ['call:incoming', 'call:ended'],
      ]);
    });

    it('goes on when another device of either closes, and ends when one in it does', async () => {
      await answer();

      anaToo.close();
      beaToo.close();
      await settle();
      expect([...ana.names(), ...bea.names()]).not.toContain('call:ended');

      ana.close();
      await vi.waitFor(() => expect(bea.names()).toContain('call:ended'));
    });

    it('keeps ringing on one device when another closes, and stops when the caller goes', async () => {
      beaToo.close();
      await settle();
      expect(ana.names()).toEqual([]);

      ana.close();
      await vi.waitFor(() =>
        expect(bea.names()).toEqual(['call:incoming', 'call:ended']),
      );
    });

    it('tells the caller when it is declined, and the other devices stop ringing', async () => {
      beaToo.emit('call:decline', { callerId: 'ana' });
      await vi.waitFor(() =>
        expect(everyone()).toEqual([
          ['call:declined'],
          [],
          ['call:incoming', 'call:ended'],
          ['call:incoming'],
        ]),
      );
    });

    it('stops ringing everywhere when the caller hangs up, and one who answers then is told', async () => {
      ana.emit('call:hangup', { targetId: 'bea' });
      await vi.waitFor(() =>
        expect(everyone().slice(2)).toEqual([
          ['call:incoming', 'call:ended'],
          ['call:incoming', 'call:ended'],
        ]),
      );

      bea.emit('call:accept', { callerId: 'ana' });
      await vi.waitFor(() =>
        expect(bea.names()).toEqual([
          'call:incoming',
          'call:ended',
          'call:ended',
        ]),
      );
      expect(ana.names()).toEqual([]);
    });
  });
});
