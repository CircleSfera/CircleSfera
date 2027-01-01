import type { AddressInfo } from 'node:net';
import { type INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { APP_GUARD, APP_PIPE } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import * as Sentry from '@sentry/nestjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_VALIDATION_OPTIONS } from '../common/config/validation.config.js';
import { RequestThrottlerGuard } from '../common/guards/request-throttler.guard.js';
import { LiveBlocksService } from '../live/live-blocks.service.js';
import { LiveGuestsService } from '../live/live-guests.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type CallPass,
  WebrtcSignalingService,
} from '../webrtc/webrtc-signaling.service.js';
import { AppGateway } from './app.gateway.js';
import { CallsGateway } from './calls.gateway.js';
import { ChatGateway } from './chat.gateway.js';
import { LiveGateway } from './live.gateway.js';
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
  const answers = new Map<string, (answer: unknown) => void>();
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
      } else if (text.startsWith(`43/${events},`)) {
        const [, id, answer] = text.match(/,(\d+)(\[.*)$/) ?? [];
        const answered = answers.get(id);
        if (typeof answered === 'function') answered(JSON.parse(answer)[0]);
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
    /** Sends a message and waits for what the server answers to it. */
    ask: (name: string, data: unknown) =>
      new Promise<unknown>((answered) => {
        const id = String(answers.size + 1);
        answers.set(id, answered);
        socket.send(`42/${events},${id}${JSON.stringify([name, data])}`);
      }),
    /** Leaves on purpose, as when signing out. */
    leave: () => socket.send(`41/${events},`),
    /** Is gone without a word, as when the connection is lost. */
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
  const setUserOnline = vi.fn(async () => undefined);
  const setUserOffline = vi.fn(async () => ({ lastSeenAt: new Date() }));
  // The live they are in, as the database has it: Hugo's, with Gael on air.
  let live: { hostId: string; status: string; viewerCount: number };
  const onAirGuest = 'gael';
  // Those who may not enter it, as in a block with its host.
  let keptOut: Set<string>;
  // What the database takes to say who may enter it.
  let entering: Promise<void> | undefined;
  // Takes someone out of the video of a live.
  const removeFromRoom = vi.fn();
  let lives: LiveBlocksService;
  // What the server waits for before it knows an account.
  const arrivalOf = new Map<string, Promise<void>>();
  // What the database takes to say that a call may be placed.
  let allowing: Promise<void> | undefined;
  // What the database takes to keep how many are watching.
  let counting: Promise<void> | undefined;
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
    counting = undefined;
    keptOut = new Set();
    entering = undefined;
    removeFromRoom.mockReset();
    live = { hostId: 'hugo', status: 'LIVE', viewerCount: 0 };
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
        CallsGateway,
        ChatGateway,
        LiveGateway,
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
            setUserOnline,
            setUserOffline,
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
            liveStream: {
              findUnique: async ({
                select,
              }: {
                select: { guests?: { where: { profileId: string } } };
              }) => ({
                ...live,
                guests:
                  select.guests?.where.profileId === onAirGuest
                    ? [{ status: 'ON_AIR' }]
                    : [],
              }),
              findMany: async ({ where }: { where: { hostId: string } }) =>
                where.hostId === live.hostId ? [{ id: 's1' }] : [],
              updateMany: async ({ data }: { data: Partial<typeof live> }) => {
                await counting;
                if (data.viewerCount === live.viewerCount) return { count: 0 };
                Object.assign(live, data);
                return { count: 1 };
              },
            },
            // None of those who are blocked is a guest of a live.
            liveGuest: {
              findMany: async () => [],
              findUnique: async () => null,
            },
            $queryRaw: async () => [],
            async $transaction(run: (tx: unknown) => unknown) {
              return run(this);
            },
          },
        },
        {
          provide: LiveRealtimeService,
          inject: [PrismaService],
          useFactory: (prisma: PrismaService) =>
            Object.assign(new LiveRealtimeService(prisma), {
              canEnterRoom: async (_streamId: string, profileId: string) => {
                const may = !keptOut.has(profileId);
                await entering;
                return may;
              },
              isKeptOut: async (_streamId: string, profileId: string) =>
                keptOut.has(profileId),
              getChatAuthor,
            }),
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
    const rooms = { removeFromRoom } as never;
    lives = new LiveBlocksService(
      new LiveGuestsService(
        app.get(PrismaService),
        app.get(LiveGateway),
        {} as never,
        {} as never,
        {} as never,
        rooms,
      ),
      app.get(PrismaService),
      app.get(LiveGateway),
      rooms,
    );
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

  it('says to everyone in a live, its host too, how many are watching it: each person once, and never the host', async () => {
    const last = (client: Awaited<ReturnType<typeof join>>) =>
      client.received
        .filter(([name]) => name === 'live:viewer_count_update')
        .at(-1)?.[1];
    const everyoneIsTold = (viewerCount: number, ...clients: any[]) =>
      vi.waitFor(() => {
        for (const client of clients) {
          expect(last(client)).toEqual({ streamId: 's1', viewerCount });
        }
        // What the live is answered with is the same number.
        expect(live.viewerCount).toBe(viewerCount);
      });
    const enter = async (account: string) => {
      const client = await join(account);
      client.emit('live:join', { streamId: 's1' });
      return client;
    };

    const hugo = await enter('hugo');
    await everyoneIsTold(0, hugo);
    const ana = await enter('ana');
    await everyoneIsTold(1, hugo, ana);
    const anaToo = await enter('ana');
    await settle();
    await everyoneIsTold(1, hugo, ana, anaToo);
    const bea = await enter('bea');
    await everyoneIsTold(2, hugo, ana, anaToo, bea);

    // A device lost without a word, with the person still on another.
    ana.close();
    await settle();
    await everyoneIsTold(2, hugo, anaToo, bea);

    // Her other one is lost too, and comes back.
    anaToo.close();
    await everyoneIsTold(1, hugo, bea);
    const anaAgain = await enter('ana');
    await everyoneIsTold(2, hugo, anaAgain, bea);

    bea.emit('live:leave', { streamId: 's1' });
    await everyoneIsTold(1, hugo, anaAgain);
    // The host coming and going changes nothing.
    hugo.emit('live:leave', { streamId: 's1' });
    await settle();
    await everyoneIsTold(1, anaAgain);

    // The host was told each number once as it changed, none twice, and
    // never who came or left.
    expect(
      hugo.received
        .filter(([name]) => name.startsWith('live:'))
        .map(([name, what]) => [name, (what as any).viewerCount]),
    ).toEqual(
      [0, 1, 2, 1, 2, 1].map((count) => ['live:viewer_count_update', count]),
    );
  });

  it('tells a live once for everyone who comes at the same moment, not once for each', async () => {
    const hugo = await join('hugo');
    hugo.emit('live:join', { streamId: 's1' });
    await settle();
    const crowd = await Promise.all(
      Array.from({ length: 12 }, (_, n) => join(`crowd-${n}`)),
    );
    hugo.received.length = 0;
    let kept!: () => void;
    counting = new Promise((done) => {
      kept = done;
    });

    // The first of them starts a count; the others come while it runs.
    for (const client of crowd) client.emit('live:join', { streamId: 's1' });
    await settle();
    kept();
    await vi.waitFor(() => {
      for (const client of [hugo, ...crowd]) {
        expect(client.received.at(-1)).toEqual([
          'live:viewer_count_update',
          { streamId: 's1', viewerCount: 12 },
        ]);
      }
    });

    await settle();

    // The number of that count, and the one of all of them.
    expect(hugo.received.length).toBeLessThanOrEqual(2);
  });

  // Hugo's live, with Ana watching on two devices and Bea on one.
  const watched = async () => {
    const people = {
      hugo: await join('hugo'),
      ana: await join('ana'),
      anaToo: await join('ana'),
      bea: await join('bea'),
    };
    for (const client of Object.values(people)) {
      client.emit('live:join', { streamId: 's1' });
    }
    await vi.waitFor(() => expect(live.viewerCount).toBe(2));
    people.ana.emit('live:chat', { streamId: 's1', message: 'Antes' });
    await vi.waitFor(() =>
      expect(people.bea.names()).toContain('live:chat_message'),
    );
    await settle();
    for (const client of Object.values(people)) client.received.length = 0;
    return people;
  };

  it.each([
    ['the host blocks them', 'hugo', 'ana'],
    ['they block the host', 'ana', 'hugo'],
  ])(
    'puts someone out of a live at once, on every device, when %s',
    async (_, by, of) => {
      const { hugo, ana, anaToo, bea } = await watched();
      // Another device of hers, not in the live.
      const anaElsewhere = await join('ana');
      await settle();
      for (const client of [hugo, ana, anaToo, bea, anaElsewhere]) {
        client.received.length = 0;
      }
      // The live service does not answer: the rest does not wait for it.
      removeFromRoom.mockReturnValue(new Promise(() => undefined));
      keptOut.add('ana');

      void lives.hideOnBlock(by, of);

      // Told as anyone who can no longer see it, and no more.
      await settle();
      for (const device of [ana, anaToo]) {
        expect(device.received).toEqual([
          ['live:unavailable', { streamId: 's1' }],
        ]);
      }
      expect(anaElsewhere.received).toEqual([]);
      expect(removeFromRoom.mock.calls).toEqual([['s1', 'ana']]);
      // The others are told of one fewer, once, and nothing they had goes.
      for (const client of [hugo, bea]) {
        expect(client.received).toEqual([
          ['live:viewer_count_update', { streamId: 's1', viewerCount: 1 }],
        ]);
      }

      // Nothing of theirs passes, nor can they come back in.
      for (const device of [ana, anaToo]) {
        device.emit('live:join', { streamId: 's1' });
        device.emit('live:chat', { streamId: 's1', message: 'Hola' });
        device.emit('live:heart', { streamId: 's1' });
        device.emit('live:send_reaction', { streamId: 's1', reaction: '🔥' });
        device.emit('live:ask_question', { streamId: 's1', question: '¿?' });
      }
      await settle();
      expect([hugo.received.length, bea.received.length]).toEqual([1, 1]);

      // Nor does what the others say reach them.
      bea.emit('live:chat', { streamId: 's1', message: 'Hola' });
      await vi.waitFor(() =>
        expect(hugo.names()).toContain('live:chat_message'),
      );
      expect([ana.received.length, anaToo.received.length]).toEqual([1, 1]);
    },
  );

  it('does not leave inside someone blocked while they were coming in', async () => {
    const { hugo, bea } = await watched();
    const cris = await join('cris');
    let answer!: () => void;
    entering = new Promise((done) => {
      answer = done;
    });
    cris.emit('live:join', { streamId: 's1' });
    await settle();

    // Read as allowed already, and in no room to be taken out of.
    keptOut.add('cris');
    await lives.hideOnBlock('hugo', 'cris');
    cris.received.length = 0;
    answer();
    await vi.waitFor(() =>
      expect(cris.received).toEqual([['live:unavailable', { streamId: 's1' }]]),
    );

    bea.emit('live:chat', { streamId: 's1', message: 'Hola' });
    cris.emit('live:chat', { streamId: 's1', message: 'Hola' });
    await settle();
    expect(cris.received).toHaveLength(1);
    // Never counted.
    expect(hugo.names()).toEqual(['live:chat_message']);
  });

  it('does not let pass the comment someone was sending as they were put out', async () => {
    const { hugo, ana } = await watched();
    let known!: () => void;
    const waiting = new Promise<void>((done) => {
      known = done;
    });
    getChatAuthor.mockImplementation(async (id: string) => {
      await waiting;
      return { id, username: id, avatar: null };
    });
    ana.emit('live:chat', { streamId: 's1', message: 'Hola' });
    ana.emit('live:ask_question', { streamId: 's1', question: '¿?' });
    await settle();

    void lives.hideOnBlock('hugo', 'ana');
    await settle();
    known();
    await settle();

    expect(hugo.names()).toEqual(['live:viewer_count_update']);
  });

  it('changes nothing in a live for two who watch it when one blocks the other', async () => {
    const { hugo, ana, anaToo, bea } = await watched();

    await lives.hideOnBlock('ana', 'bea');
    await settle();
    expect(
      [hugo, ana, anaToo, bea].flatMap((client) => client.received),
    ).toEqual([]);
    expect(removeFromRoom).not.toHaveBeenCalled();

    ana.emit('live:chat', { streamId: 's1', message: 'Una' });
    bea.emit('live:chat', { streamId: 's1', message: 'Otra' });
    await vi.waitFor(() => {
      for (const client of [hugo, ana, anaToo, bea]) {
        expect(client.names()).toEqual([
          'live:chat_message',
          'live:chat_message',
        ]);
      }
    });
  });

  it('takes a comment off every screen of a live when its host deletes it, and for nobody else', async () => {
    const [hugo, gael, ana, outside] = [
      await join('hugo'),
      await join(onAirGuest),
      await join('ana'),
      await join('hugo'),
    ];
    for (const client of [hugo, gael, ana]) {
      client.emit('live:join', { streamId: 's1' });
    }
    await settle();
    const deleted = () =>
      [hugo, gael, ana].map((client) =>
        client.received
          .filter(([name]) => name === 'live:comment_deleted')
          .map(([, what]) => what),
      );
    const message = { streamId: 's1', commentId: 'k1' };

    // A guest on air may pin a comment, not delete it; nor may a viewer, nor
    // a connection that is not in the live.
    gael.emit('live:pin_comment', {
      ...message,
      message: 'Hola',
      username: 'ana',
    });
    for (const client of [gael, ana, outside]) {
      client.emit('live:delete_comment', message);
    }
    await settle();
    expect(ana.names()).toContain('live:comment_pinned');
    expect(deleted()).toEqual([[], [], []]);

    hugo.emit('live:delete_comment', { streamId: 's1' });
    await vi.waitFor(() => expect(hugo.errors()).toHaveLength(1));
    hugo.emit('live:delete_comment', message);
    await vi.waitFor(() =>
      expect(deleted()).toEqual([
        [{ commentId: 'k1' }],
        [{ commentId: 'k1' }],
        [{ commentId: 'k1' }],
      ]),
    );

    // Not once the live is over.
    live.status = 'ENDED';
    hugo.emit('live:delete_comment', { ...message, commentId: 'k2' });
    await settle();
    expect(deleted()[2]).toEqual([{ commentId: 'k1' }]);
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

  it('comes and goes once, however many parts the channel has', async () => {
    const ana = await join('ana');
    await settle();
    expect(setUserOnline).toHaveBeenCalledTimes(1);

    ana.close();

    await vi.waitFor(() => expect(setUserOffline).toHaveBeenCalledTimes(1));
    await settle();
    expect(setUserOffline).toHaveBeenCalledTimes(1);
  });

  it('spends one allowance, whatever part of the app its messages are for', async () => {
    const ana = await join('ana');
    ana.emit('live:join', { streamId: 's1' });
    await settle();
    for (let at = 0; at < SOCKET_BURST * 2; at += 1) {
      ana.emit('call:signal', signal);
    }

    ana.emit('live:chat', { streamId: 's1', message: 'Hola' });

    await settle();
    expect(ana.names()).not.toContain('live:chat_message');
    // Another account has its own.
    const bea = await join('bea');
    bea.emit('live:join', { streamId: 's1' });
    await settle();
    bea.emit('live:chat', { streamId: 's1', message: 'Hola' });
    await vi.waitFor(() => expect(bea.names()).toContain('live:chat_message'));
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

    let passes: { ana?: CallPass; bea?: CallPass };
    const passIn = (what: unknown) =>
      (what as { pass?: CallPass } | undefined)?.pass;
    const answer = async () => {
      const taken = bea.ask('call:accept', { callerId: 'ana' });
      await vi.waitFor(() =>
        expect(everyone()).toEqual([
          ['call:accepted'],
          [],
          ['call:incoming'],
          // It stops ringing.
          ['call:incoming', 'call:ended'],
        ]),
      );
      passes = {
        ana: passIn(ana.received.at(-1)?.[1]),
        bea: passIn(await taken),
      };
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

      ana.leave();
      await vi.waitFor(() => expect(bea.names()).toContain('call:ended'));
    });

    it('is taken up again by a device that lost its connection, and by no other', async () => {
      await answer();
      ana.emit('call:signal', { targetId: 'bea', signal: offer });
      await vi.waitFor(() => expect(bea.names()).toContain('call:signal'));
      bea.received.length = 0;
      ana.close();
      await settle();
      expect(bea.names()).not.toContain('call:ended');

      // Another device of the same person, with no pass or with one that is
      // not its own, and someone else with the right one.
      const { callId } = passes.ana as CallPass;
      const refused = { ok: false };
      expect([
        await anaToo.ask('call:resume', { callId, pass: 'guess' }),
        await anaToo.ask('call:resume', passes.bea),
        await (await join('cris')).ask('call:resume', passes.ana),
      ]).toEqual([refused, refused, refused]);
      expect(bea.names()).not.toContain('call:peer_resumed');

      const back = await join('ana');
      expect(await back.ask('call:resume', passes.ana)).toEqual({ ok: true });
      await vi.waitFor(() =>
        expect(bea.names()).toContain('call:peer_resumed'),
      );

      // The call goes on between the new connection and the other person's.
      await new Promise((done) => setTimeout(done, 2_000));
      back.emit('call:signal', { targetId: 'bea', signal: offer });
      await vi.waitFor(() => expect(bea.names()).toContain('call:signal'));
      bea.emit('call:signal', { targetId: 'ana', signal: { type: 'answer' } });
      await vi.waitFor(() => expect(back.names()).toContain('call:signal'));
    });

    it('tells nobody twice of an answer that is said twice', async () => {
      const eva = await join('eva');
      await eva.ask('call:invite', { recipientId: 'fran', type: 'audio' });
      const fran = await join('fran');
      const first = await fran.ask('call:accept', { callerId: 'eva' });
      expect(await fran.ask('call:accept', { callerId: 'eva' })).toEqual(first);
      await settle();
      expect(fran.names()).not.toContain('call:ended');
      expect(eva.names().filter((name) => name === 'call:accepted')).toEqual([
        'call:accepted',
      ]);
    });

    it('takes the call up from a new connection by saying the same answer again', async () => {
      const gema = await join('gema');
      await gema.ask('call:invite', { recipientId: 'hugo', type: 'audio' });
      const said = { callerId: 'gema', answerId: 'the-answer-of-this-phone' };
      const hugo = await join('hugo');
      const first = await hugo.ask('call:accept', said);

      const other = await join('hugo');
      other.emit('call:accept', { ...said, answerId: 'of-another-phone' });
      await vi.waitFor(() => expect(other.names()).toContain('call:ended'));

      const back = await join('hugo');
      expect(await back.ask('call:accept', said)).toEqual(first);
      await vi.waitFor(() =>
        expect(gema.names()).toContain('call:peer_resumed'),
      );
      gema.emit('call:signal', { targetId: 'hugo', signal: offer });
      await vi.waitFor(() => expect(back.names()).toContain('call:signal'));
      expect(hugo.names()).not.toContain('call:signal');
    });

    it('is told of an answer that went to a connection that was lost', async () => {
      const placed = await join('cris');
      const { pass } = (await placed.ask('call:invite', {
        recipientId: 'dani',
        type: 'audio',
      })) as { pass: CallPass };
      const dani = await join('dani');
      const back = await join('cris');
      // The server does not know yet that the first one is gone.
      dani.emit('call:accept', { callerId: 'cris' });
      await vi.waitFor(() => expect(placed.names()).toContain('call:accepted'));

      expect(await back.ask('call:resume', pass)).toEqual({ ok: true });
      await vi.waitFor(() =>
        expect(back.received.at(-1)).toEqual([
          'call:accepted',
          { receiverId: 'dani', pass },
        ]),
      );
    });

    it('goes on when the connection that was replaced is found to be gone', async () => {
      await answer();
      const back = await join('ana');
      expect(await back.ask('call:resume', passes.ana)).toEqual({ ok: true });

      ana.close();
      await settle();
      back.emit('call:signal', { targetId: 'bea', signal: offer });
      await vi.waitFor(() => expect(bea.names()).toContain('call:signal'));
      expect(bea.names()).not.toContain('call:ended');
    });

    it('is ended by who hung up without a connection, once they have another', async () => {
      await answer();
      ana.close();
      const back = await join('ana');

      back.emit('call:hangup', { targetId: 'bea', ...passes.ana });

      await vi.waitFor(() => expect(bea.names()).toContain('call:ended'));
      // Neither is left busy.
      expect(await bea.ask('call:resume', passes.bea)).toEqual({ ok: false });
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
