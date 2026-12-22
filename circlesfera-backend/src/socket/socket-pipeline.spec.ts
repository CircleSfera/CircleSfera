import type { AddressInfo } from 'node:net';
import { type INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { APP_GUARD, APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import * as Sentry from '@sentry/nestjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_VALIDATION_OPTIONS } from '../common/config/validation.config.js';
import { RequestThrottlerGuard } from '../common/guards/request-throttler.guard.js';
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
    errors: () => received.filter(([name]) => name === 'exception'),
    emit: (name: string, ...data: unknown[]) =>
      socket.send(`42/${events},${JSON.stringify([name, ...data])}`),
    close: () => socket.close(),
  };
}

describe('a realtime message, over a real socket', () => {
  let app: INestApplication;
  let port: number;
  let clients: Array<{ close: () => void }>;
  const authorizeSignal = vi.fn(() => false);
  const getChatAuthor = vi.fn();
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
    vi.clearAllMocks();
    warn = vi.spyOn(Logger.prototype, 'warn').mockReturnValue();
    error = vi.spyOn(Logger.prototype, 'error').mockReturnValue();
    vi.spyOn(Logger.prototype, 'log').mockReturnValue();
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
            }) => ({
              user: {
                sub: client.handshake.auth.account,
                profileId: client.handshake.auth.account,
              },
              conversationIds: new Set(),
            }),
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
        {
          provide: WebrtcSignalingService,
          useValue: { authorizeSignal, handleUserDisconnect: () => [] },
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

    authorizeSignal.mockClear();
    bea.emit('call:signal', { ...signal, targetId: 'ana' });
    await vi.waitFor(() => expect(authorizeSignal).toHaveBeenCalledTimes(1));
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
});
