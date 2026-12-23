import { describe, expect, it } from 'vitest';
import type { Message } from '../../types';
import {
  catchUpMessages,
  mergeServerMessagesWithOptimistic,
  upsertSentMessage,
} from './mergeChatMessages';

function msg(overrides: Partial<Message> = {}): Message {
  return {
    id: 'server-1',
    content: 'Hey!',
    conversationId: 'conv-1',
    senderId: 'me',
    createdAt: '2026-08-21T01:18:00.000Z',
    updatedAt: '2026-08-21T01:18:00.000Z',
    ...overrides,
  } as Message;
}

describe('mergeServerMessagesWithOptimistic', () => {
  it('keeps a temp bubble when the history fetch is still empty', () => {
    const pending = msg({
      id: 'temp-1',
      tempId: 'temp-1',
      content: 'Como estas?',
    });

    expect(
      mergeServerMessagesWithOptimistic([], [pending]).map((m) => m.content),
    ).toEqual(['Como estas?']);
  });

  it('drops the temp bubble once the server list includes the same send', () => {
    const pending = msg({
      id: 'temp-1',
      tempId: 'temp-1',
      content: 'Como estas?',
    });
    const persisted = msg({ id: 'real-1', content: 'Como estas?' });

    expect(
      mergeServerMessagesWithOptimistic([persisted], [pending]).map(
        (m) => m.id,
      ),
    ).toEqual(['real-1']);
  });

  it('keeps a GIF received during the fetch, though an older GIF has the same empty text', () => {
    const gif = (id: string) => ({
      id,
      title: '',
      url: `https://media.giphy.com/media/${id}/200.webp`,
      width: 200,
      height: 150,
    });
    const older = msg({
      id: 'real-1',
      senderId: 'ana',
      content: '',
      gif: gif('g-1'),
    });
    const received = msg({
      id: 'real-2',
      tempId: 'temp-ana',
      senderId: 'ana',
      content: '',
      gif: gif('g-2'),
    });

    expect(
      mergeServerMessagesWithOptimistic([older], [received]).map((m) => m.id),
    ).toEqual(['real-1', 'real-2']);
    expect(
      mergeServerMessagesWithOptimistic([older, received], [received]).map(
        (m) => m.id,
      ),
    ).toEqual(['real-1', 'real-2']);
  });

  it('keeps a GIF still sending when an older GIF of the sender is in the list', () => {
    const older = msg({
      id: 'real-1',
      content: '',
      gif: {
        id: 'g-1',
        title: '',
        url: 'https://media.giphy.com/a.webp',
        width: 1,
        height: 1,
      },
    });
    const sending = msg({
      id: 'temp-2',
      tempId: 'temp-2',
      content: '',
      gif: {
        id: 'g-2',
        title: '',
        url: 'https://media.giphy.com/b.webp',
        width: 1,
        height: 1,
      },
    });

    expect(
      mergeServerMessagesWithOptimistic([older], [sending]).map((m) => m.id),
    ).toEqual(['real-1', 'temp-2']);
  });
});

describe('catchUpMessages', () => {
  const at = (minute: number, overrides: Partial<Message> = {}) =>
    msg({
      id: `m${minute}`,
      createdAt: `2026-08-21T01:${String(minute).padStart(2, '0')}:00.000Z`,
      ...overrides,
    } as Partial<Message>);
  const caught = (latest: Message[], shown: Message[]) => {
    const { messages, keptOlder } = catchUpMessages(latest, shown);
    return [messages.map((m) => m.id), keptOlder];
  };

  it('keeps the older messages scrolled up to, and adds what came', () => {
    expect(caught([at(3), at(4), at(5)], [at(1), at(2), at(3), at(4)])).toEqual(
      [['m1', 'm2', 'm3', 'm4', 'm5'], true],
    );
  });

  it('starts from the latest when they do not meet what was shown', () => {
    const sent = at(2, { tempId: 'temp-2' });
    expect(caught([at(7), at(8)], [at(1), sent])).toEqual([
      ['m7', 'm8'],
      false,
    ]);
  });

  it('keeps one that came after the latest were read, and one being sent', () => {
    const sending = at(9, { id: 'temp-9', tempId: 'temp-9', content: 'Voy' });
    expect(caught([at(1), at(2)], [at(1), at(3), sending])).toEqual([
      ['m1', 'm2', 'm3', 'temp-9'],
      false,
    ]);
    expect(caught([], [at(1)])).toEqual([['m1'], false]);
  });
});

describe('upsertSentMessage', () => {
  it('replaces the matching temp bubble with the persisted message', () => {
    const pending = msg({ id: 'temp-1', tempId: 'temp-1', content: 'Hey!' });
    const persisted = msg({ id: 'real-1', tempId: 'temp-1', content: 'Hey!' });

    expect(upsertSentMessage([pending], persisted).map((m) => m.id)).toEqual([
      'real-1',
    ]);
  });

  it('re-inserts the sent message if a stale fetch wiped the optimistic row', () => {
    const persisted = msg({ id: 'real-1', tempId: 'temp-1', content: 'Hey!' });

    expect(upsertSentMessage([], persisted).map((m) => m.id)).toEqual([
      'real-1',
    ]);
  });
});
