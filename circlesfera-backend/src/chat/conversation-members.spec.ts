import { describe, expect, it, vi } from 'vitest';
import {
  conversationFor,
  conversationsFor,
  SHOWN_MEMBERS,
} from './conversation-members.js';

const database = (
  blocks: { blockerId: string; blockedId: string }[] = [],
  restricters: string[] = [],
) =>
  ({
    block: { findMany: vi.fn().mockResolvedValue(blocks) },
    restriction: {
      findMany: vi
        .fn()
        .mockResolvedValue(
          restricters.map((restricterId) => ({ restricterId })),
        ),
    },
  }) as never;

const joined = new Date('2026-01-01T00:00:00.000Z');
const read = new Date('2026-01-02T00:00:00.000Z');
const removed = new Date('2026-01-03T00:00:00.000Z');
const conversation = (isGroup: boolean) => ({
  id: 'c',
  isGroup,
  participants: [
    {
      profileId: 'me',
      createdAt: joined,
      lastReadAt: read,
      deletedAt: removed,
      hasAccepted: false,
      profile: { id: 'me', username: 'me' },
    },
    {
      profileId: 'bob',
      createdAt: joined,
      lastReadAt: read,
      deletedAt: removed,
      hasAccepted: false,
      profile: { id: 'bob', username: 'bob' },
    },
  ],
});

describe('what a conversation says of its members', () => {
  it('reads nothing that a member chose only for themselves', () => {
    for (const own of [
      'mutedUntil',
      'pinnedAt',
      'clearedAt',
      'requestHiddenByWords',
    ]) {
      expect(SHOWN_MEMBERS.select).not.toHaveProperty(own);
    }
  });

  it('shows a member in a block with the viewer as unavailable', async () => {
    const shown = await conversationFor(
      database([{ blockerId: 'bob', blockedId: 'me' }]),
      'me',
      conversation(true),
    );
    expect(shown.participants[1].profile).toEqual({
      id: 'bob',
      username: null,
      unavailable: true,
    });
    expect(shown.participants[0].profile.username).toBe('me');
  });

  it('shows a member who restricts the viewer as one who read nothing since joining', async () => {
    const shown = await conversationFor(
      database([], ['bob']),
      'me',
      conversation(true),
    );
    expect(shown.participants.map((p) => p.lastReadAt)).toEqual([read, joined]);
  });

  it('says in a group who is no longer in it, and in a chat of two only of the viewer', async () => {
    const [group, two] = await conversationsFor(database(), 'me', [
      conversation(true),
      conversation(false),
    ]);
    expect(group.participants.map((p) => p.deletedAt)).toEqual([
      removed,
      removed,
    ]);
    expect(two.participants.map((p) => p.deletedAt)).toEqual([removed, null]);
  });

  it('says in a group who has yet to accept, and in a chat of two only of the viewer', async () => {
    const [group, two] = await conversationsFor(database(), 'me', [
      conversation(true),
      conversation(false),
    ]);
    expect(group.participants.map((p) => p.hasAccepted)).toEqual([
      false,
      false,
    ]);
    expect(two.participants.map((p) => p.hasAccepted)).toEqual([false, true]);
  });

  it('leaves as it is a conversation with nothing to hide, or with no members', async () => {
    const group = conversation(true);
    const empty: { id: string; participants?: [] } = { id: 'c' };
    const [first, second] = await conversationsFor(database(), 'me', [
      group,
      empty,
    ] as (typeof group)[]);
    expect(first).toBe(group);
    expect(second).toBe(empty);
  });
});
