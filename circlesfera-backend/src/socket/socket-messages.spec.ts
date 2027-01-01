import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type {
  ClientEventPayload,
  ClientToServerEvents,
} from '@circlesfera/shared';
import {
  type ArgumentMetadata,
  BadRequestException,
  Logger,
  ValidationPipe,
} from '@nestjs/common';
import {
  MESSAGE_MAPPING_METADATA,
  MESSAGE_METADATA,
} from '@nestjs/websockets/constants';
import * as Sentry from '@sentry/nestjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_VALIDATION_OPTIONS } from '../common/config/validation.config.js';
import { AppGateway } from './app.gateway.js';
import { CallsGateway } from './calls.gateway.js';
import { ChatGateway } from './chat.gateway.js';
import { LiveGateway } from './live.gateway.js';
import {
  SOCKET_ERROR_LINES_PER_MINUTE,
  SocketErrorsFilter,
} from './socket-errors.filter.js';

vi.mock('@sentry/nestjs', async (original) => ({
  ...(await original<typeof import('@sentry/nestjs')>()),
  captureException: vi.fn(),
}));

// What the app sends for each realtime message. The handlers' own tests call
// them directly, past the validation every message goes through first, so a
// message the validation refuses would pass them all.
const SENT: {
  [E in keyof ClientToServerEvents]: ClientEventPayload<E>[];
} = {
  typing_start: [{ conversationId: 'c1', recipientId: 'p2' }],
  typing_stop: [{ conversationId: 'c1', recipientId: 'p2' }],
  send_reaction: [{ messageId: 'm1', conversationId: 'c1', reaction: '❤️' }],
  mark_read: [{ conversationId: 'c1', recipientId: 'p2' }],
  'call:invite': [
    { recipientId: 'p2', type: 'audio' },
    { recipientId: 'p2', type: 'video' },
  ],
  'call:accept': [{ callerId: 'p1' }],
  'call:decline': [{ callerId: 'p1' }],
  'call:signal': [
    { targetId: 'p2', signal: { type: 'offer', sdp: 'v=0' } },
    {
      targetId: 'p2',
      signal: {
        type: 'candidate',
        candidate: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 },
      },
    },
  ],
  'call:hangup': [
    { targetId: 'p2' },
    { targetId: 'p2', callId: 'c1', pass: 'a1' },
  ],
  'call:resume': [{ callId: 'c1', pass: 'a1' }],
  'live:join': [{ streamId: 's1' }],
  'live:leave': [{ streamId: 's1' }],
  'live:chat': [{ streamId: 's1', message: 'Hola' }],
  'live:pin_comment': [
    {
      streamId: 's1',
      commentId: 'k1',
      message: 'Hola',
      username: 'ana',
      avatar: null,
    },
  ],
  'live:unpin_comment': [{ streamId: 's1' }],
  'live:delete_comment': [{ streamId: 's1', commentId: 'k1' }],
  'live:heart': [{ streamId: 's1' }],
  'live:send_reaction': [{ streamId: 's1', reaction: '🔥' }],
  'live:ask_question': [
    { streamId: 's1', question: '¿Qué cámara?', username: 'ana' },
  ],
  'live:highlight_question': [
    {
      streamId: 's1',
      questionId: 'q1',
      question: '¿Qué cámara?',
      username: 'ana',
      avatar: '/uploads/a.jpg',
    },
  ],
  'live:clear_question': [{ streamId: 's1' }],
};

// The class of the message each handler takes, as the server reads it when
// it runs.
function handledMessages(): Map<string, ArgumentMetadata['metatype']> {
  const handled = new Map<string, ArgumentMetadata['metatype']>();
  for (const part of [AppGateway, CallsGateway, ChatGateway, LiveGateway]) {
    const proto = part.prototype as unknown as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(proto)) {
      const handler = proto[name];
      if (typeof handler !== 'function' || name === 'constructor') continue;
      if (!Reflect.getMetadata(MESSAGE_MAPPING_METADATA, handler)) continue;
      const [metatype] = Reflect.getMetadata('design:paramtypes', proto, name);
      const events = [Reflect.getMetadata(MESSAGE_METADATA, handler)].flat();
      // Two parts that took the same message would both act on it.
      for (const event of events) {
        if (handled.has(event)) throw new Error(`${event} is taken twice`);
        handled.set(String(event), metatype);
      }
    }
  }
  return handled;
}

describe('the realtime messages of the app', () => {
  const pipe = new ValidationPipe(APP_VALIDATION_OPTIONS);
  const check = (event: string, message: unknown) =>
    pipe.transform(message, {
      type: 'body',
      metatype: handledMessages().get(event),
    });

  it.each(
    Object.entries(SENT).flatMap(([event, messages]) =>
      messages.map((message) => [event, message] as const),
    ),
  )('%s is accepted as the app sends it', async (event, message) => {
    expect(handledMessages().has(event)).toBe(true);
    await expect(check(event, message)).resolves.toMatchObject(
      message as object,
    );
  });

  it('has an example of every message the server handles', () => {
    expect([...handledMessages().keys()].sort()).toEqual(
      Object.keys(SENT).sort(),
    );
  });

  it('refuses a field no message has, and a message without what it needs', async () => {
    await expect(
      check('live:chat', { streamId: 's1', message: 'Hola', role: 'HOST' }),
    ).rejects.toThrow(BadRequestException);
    await expect(check('live:chat', { streamId: 's1' })).rejects.toThrow(
      BadRequestException,
    );
    await expect(check('call:signal', { targetId: 'p2' })).rejects.toThrow(
      BadRequestException,
    );
  });
});

// A class imported only as a type is gone when the server runs, and what it
// checks is then refused, or not checked at all.
it('no controller nor gateway imports as a type the class of what it takes', () => {
  const src = resolve(import.meta.dirname, '..');
  const found: string[] = [];
  for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!/\.(controller|gateway)\.ts$/.test(file)) continue;
    const code = readFileSync(join(src, file), 'utf8');
    const types = [
      ...[...code.matchAll(/import type \{([^}]*)\}/g)].map(
        ([, names]) => names,
      ),
      ...[...code.matchAll(/\btype (\w+)\s*[,}]/g)].map(([, name]) => name),
    ].join(',');
    for (const [, name] of code.matchAll(
      /@(?:Body|MessageBody|Query)\([^)]*\)\s*\w+\??:\s*(\w+Dto)\b/g,
    )) {
      if (new RegExp(`\\b${name}\\b`).test(types))
        found.push(`${file}: ${name}`);
    }
  }
  expect(found).toEqual([]);
});

describe('SocketErrorsFilter', () => {
  const client = { emit: vi.fn() };
  const host = {
    switchToWs: () => ({
      getClient: () => client,
      getPattern: () => 'live:chat',
      getData: () => ({ message: 'something private' }),
    }),
  };

  afterEach(() => vi.restoreAllMocks());

  it('logs a message refused by its event and its fields, never what it carried', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockReturnValue();
    const refused = await new ValidationPipe(APP_VALIDATION_OPTIONS)
      .transform(
        { message: 'something private' },
        { type: 'body', metatype: handledMessages().get('live:chat') },
      )
      .catch((error: unknown) => error);

    new SocketErrorsFilter().catch(refused, host as never);

    const [line] = warn.mock.calls[0];
    expect(line).toContain('live:chat');
    expect(line).toContain('streamId');
    expect(line).not.toContain('something private');
    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(client.emit).toHaveBeenCalledWith('exception', expect.anything());
  });

  it('writes no more lines in a minute than its limit, the one that tells of the rest included', () => {
    vi.useFakeTimers({ now: 10_000_000 });
    try {
      const error = vi.spyOn(Logger.prototype, 'error').mockReturnValue();
      const filter = new SocketErrorsFilter();
      const fail = (times: number) => {
        for (let at = 0; at < times; at += 1) {
          filter.catch(new Error('down'), host as never);
        }
      };

      fail(SOCKET_ERROR_LINES_PER_MINUTE + 5);
      expect(error).toHaveBeenCalledTimes(SOCKET_ERROR_LINES_PER_MINUTE);

      error.mockClear();
      vi.advanceTimersByTime(60_000);
      fail(SOCKET_ERROR_LINES_PER_MINUTE + 5);
      expect(error.mock.calls[0][0]).toContain('5 more realtime messages');
      expect(error).toHaveBeenCalledTimes(SOCKET_ERROR_LINES_PER_MINUTE);
    } finally {
      vi.useRealTimers();
    }
  });

  it('logs and reports one that failed inside', () => {
    const error = vi.spyOn(Logger.prototype, 'error').mockReturnValue();
    const failure = new Error('database down');

    new SocketErrorsFilter().catch(failure, host as never);

    expect(error.mock.calls[0][0]).toContain('"live:chat" failed');
    expect(Sentry.captureException).toHaveBeenCalledWith(failure);
  });
});
