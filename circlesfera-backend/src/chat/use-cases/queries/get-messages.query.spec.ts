import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppException } from '../../../common/errors/app.exception.js';
import type { CryptoService } from '../../../common/services/crypto.service.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import { ChatAuthorizationService } from '../../services/chat-authorization.service.js';
import { GetMessagesQuery, MESSAGE_PAGE } from './get-messages.query.js';

describe('GetMessagesQuery', () => {
  let query: GetMessagesQuery;
  let mockPrisma: {
    participant: { findFirst: ReturnType<typeof vi.fn> };
    profile: { findUnique: ReturnType<typeof vi.fn> };
    message: { findMany: ReturnType<typeof vi.fn> };
    block: { findMany: ReturnType<typeof vi.fn> };
    user: { findMany: ReturnType<typeof vi.fn> };
    post: { findMany: ReturnType<typeof vi.fn> };
    story: { findMany: ReturnType<typeof vi.fn> };
    highlightStory: { findMany: ReturnType<typeof vi.fn> };
  };
  let mockCryptoService: { decrypt: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    mockPrisma = {
      participant: { findFirst: vi.fn() },
      profile: { findUnique: vi.fn() },
      message: { findMany: vi.fn() },
      block: { findMany: vi.fn().mockResolvedValue([]) },
      user: { findMany: vi.fn().mockResolvedValue([]) },
      // Every shared post may be opened, unless a test says otherwise.
      post: {
        findMany: vi.fn(async ({ where }) =>
          where.id.in.map((id: string) => ({ id })),
        ),
      },
      story: { findMany: vi.fn() },
      highlightStory: { findMany: vi.fn() },
    };
    mockCryptoService = {
      decrypt: vi.fn((c: string) => `decrypted_${c}`),
    };
    query = new GetMessagesQuery(
      mockPrisma as unknown as PrismaService,
      mockCryptoService as unknown as CryptoService,
      new ChatAuthorizationService(mockPrisma as unknown as PrismaService),
    );
  });

  it('throws Forbidden if profileId is passed and caller is not a participant', async () => {
    mockPrisma.participant.findFirst.mockResolvedValue(null);

    await expect(query.execute('conv-1', 50, 'prof-1')).rejects.toThrow(
      AppException,
    );
  });

  it('fetches and decrypts messages with clearedAt filter when set', async () => {
    const clearedDate = new Date('2026-01-01');
    mockPrisma.participant.findFirst.mockResolvedValue({
      clearedAt: clearedDate,
    });
    mockPrisma.profile.findUnique.mockResolvedValue({ userId: 'user-1' });

    mockPrisma.message.findMany.mockResolvedValue([
      {
        id: 'msg-1',
        content: 'enc_hello',
        senderId: 'prof-1',
      },
    ]);

    const result = await query.execute('conv-1', 50, 'prof-1');

    expect(mockPrisma.message.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          conversationId: 'conv-1',
          kind: 'USER',
          createdAt: { gt: clearedDate },
        },
        take: 50,
      }),
    );
    expect(result[0].content).toBe('decrypted_enc_hello');
  });

  it('keeps a message that shares a post moderation removed, without the post', async () => {
    mockPrisma.participant.findFirst.mockResolvedValue({ clearedAt: null });
    mockPrisma.profile.findUnique.mockResolvedValue({ userId: 'user-1' });
    mockPrisma.message.findMany.mockResolvedValue([
      {
        id: 'msg-3',
        content: null,
        senderId: 'prof-1',
        postId: 'post-archived',
        post: {
          id: 'post-archived',
          moderationStatus: 'VISIBLE',
          deletedAt: null,
          archivedAt: new Date(),
        },
      },
      {
        id: 'msg-2',
        content: null,
        senderId: 'prof-1',
        postId: 'post-hidden',
        post: { id: 'post-hidden', moderationStatus: 'HIDDEN' },
      },
      {
        id: 'msg-1',
        content: null,
        senderId: 'prof-1',
        postId: 'post-removed',
        post: { id: 'post-removed', moderationStatus: 'REMOVED' },
      },
      {
        id: 'msg-0',
        content: null,
        senderId: 'prof-1',
        postId: 'post-deleted',
        post: {
          id: 'post-deleted',
          moderationStatus: 'VISIBLE',
          deletedAt: new Date(),
        },
      },
    ]);

    const result = await query.execute('conv-1', 50, 'prof-1');

    // One its author deleted is shown as not available, as a removed one.
    expect(result[0]).toMatchObject({ postId: 'post-deleted', post: null });
    expect(result[1]).toMatchObject({ postId: 'post-removed', post: null });
    expect(result[2]).toMatchObject({
      post: { id: 'post-hidden', moderationStatus: 'HIDDEN' },
    });
    // One its author archived is in their archive only: not available here.
    expect(result[3]).toMatchObject({ postId: 'post-archived', post: null });
  });

  it('shows a message that was once sent locked whole to every reader', async () => {
    mockPrisma.participant.findFirst.mockResolvedValue({ clearedAt: null });
    mockPrisma.message.findMany.mockResolvedValue([
      {
        id: 'msg-once-locked',
        content: 'enc_secret',
        senderId: 'prof-creator',
        url: 'https://cdn/secret.jpg',
        mediaType: 'image',
      },
    ]);

    const result = await query.execute('conv-1', 50, 'prof-viewer');

    expect(result[0].content).toBe('decrypted_enc_secret');
    expect(result[0].url).toBe('https://cdn/secret.jpg');
    expect(result[0].mediaType).toBe('image');
  });

  it('prefers the linked Media rows over the inline columns, and exposes status', async () => {
    mockPrisma.message.findMany.mockResolvedValue([
      {
        id: 'msg-media',
        content: null,
        senderId: 'prof-1',
        url: 'https://cdn/stale.mp4',
        standardUrl: null,
        thumbnailUrl: null,
        voiceUrl: 'https://cdn/stale-voice.m4a',
        media: {
          url: 'https://cdn/stale.mp4',
          standardUrl: null,
          thumbnailUrl: null,
          status: 'PENDING',
        },
        voiceMedia: { url: 'https://cdn/resolved-voice.m4a' },
      },
    ]);

    const result = await query.execute('conv-1', 50);

    expect(result[0].status).toBe('PENDING');
    expect(result[0].voiceUrl).toBe('https://cdn/resolved-voice.m4a');
    expect(result[0]).not.toHaveProperty('media');
    expect(result[0]).not.toHaveProperty('voiceMedia');
  });

  it('shows no file of a deleted message, even one its row or its Media rows still name', async () => {
    mockPrisma.participant.findFirst.mockResolvedValue({ clearedAt: null });
    mockPrisma.profile.findUnique.mockResolvedValue({ userId: 'user-1' });
    mockPrisma.message.findMany.mockResolvedValue([
      {
        id: 'msg-1',
        content: '',
        senderId: 'prof-2',
        isDeleted: true,
        url: null,
        standardUrl: '/uploads/v/master.m3u8',
        thumbnailUrl: '/uploads/v/thumb.jpg',
        mediaType: 'video',
        voiceUrl: '/uploads/voice.webm',
        voiceDuration: 3,
        voiceWaveform: [0.5],
        gif: { id: 'abc123' },
        media: {
          url: '/uploads/v.mp4',
          standardUrl: '/uploads/v/master.m3u8',
          thumbnailUrl: '/uploads/v/thumb.jpg',
          status: 'READY',
        },
        voiceMedia: { url: '/uploads/voice.webm' },
      },
    ]);

    const [message] = await query.execute('conv-1', 50, 'prof-1');

    expect(message).toMatchObject({
      url: null,
      standardUrl: null,
      thumbnailUrl: null,
      mediaType: null,
      voiceUrl: null,
      voiceDuration: null,
      voiceWaveform: null,
      gif: null,
    });
  });

  it('shows no file of a deleted message quoted by a reply', async () => {
    mockPrisma.participant.findFirst.mockResolvedValue({ clearedAt: null });
    mockPrisma.profile.findUnique.mockResolvedValue({ userId: 'user-1' });
    const quoted = {
      id: 'msg-1',
      isDeleted: true,
      url: '/uploads/a.jpg',
      standardUrl: '/uploads/a_std.webp',
      thumbnailUrl: '/uploads/a_thumb.webp',
      mediaType: 'image',
      voiceUrl: '/uploads/voice.webm',
      voiceDuration: 3,
      voiceWaveform: [0.5],
      gif: { id: 'abc123' },
    };
    const live = { ...quoted, id: 'msg-0', isDeleted: false };
    mockPrisma.message.findMany.mockResolvedValue([
      { id: 'msg-2', content: '', senderId: 'prof-2', replyTo: quoted },
      { id: 'msg-3', content: '', senderId: 'prof-2', replyTo: live },
    ]);

    const result = (await query.execute('conv-1', 50, 'prof-1')) as unknown as {
      replyTo: Record<string, unknown>;
    }[];
    const [toLive, toDeleted] = result;

    expect(toDeleted.replyTo).toMatchObject({
      url: null,
      standardUrl: null,
      thumbnailUrl: null,
      mediaType: null,
      voiceUrl: null,
      voiceDuration: null,
      voiceWaveform: null,
      gif: null,
    });
    // A reply to a message still there quotes it as it is.
    expect(toLive.replyTo.url).toBe('/uploads/a.jpg');
  });

  it('allows fetching without profileId (system usage) and handles null content', async () => {
    // Newest first from the database.
    mockPrisma.message.findMany.mockResolvedValue([
      { id: 'msg-null-content', content: null },
      { id: 'msg-sys', content: 'enc_system' },
    ]);

    const result = await query.execute('conv-1', 20);

    expect(mockPrisma.participant.findFirst).not.toHaveBeenCalled();
    expect(result[0].content).toBe('decrypted_enc_system');
    expect(result[1].content).toBeNull();
  });

  describe('which messages', () => {
    const msg = (id: string, at: string) => ({
      id,
      content: null,
      senderId: 'prof-2',
      createdAt: new Date(at),
    });

    beforeEach(() => {
      mockPrisma.participant.findFirst.mockResolvedValue({ clearedAt: null });
      mockPrisma.profile.findUnique.mockResolvedValue({ userId: 'user-1' });
    });

    it('takes the latest ones and gives them oldest first, as they are read', async () => {
      // The database answers newest first.
      mockPrisma.message.findMany.mockResolvedValue([
        msg('m3', '2026-10-18T12:00:00.000Z'),
        msg('m2', '2026-10-18T11:00:00.000Z'),
      ]);

      const result = await query.execute('conv-1', 2, 'prof-1');

      expect(mockPrisma.message.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { conversationId: 'conv-1', kind: 'USER' },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 2,
        }),
      );
      expect(result.map((m) => m.id)).toEqual(['m2', 'm3']);
    });

    it('gives notices from the app only to an app that understands them', async () => {
      mockPrisma.message.findMany.mockResolvedValue([
        { ...msg('n1', '2026-10-18T12:00:00.000Z'), kind: 'ADMIN_GRANTED' },
      ]);

      const result = await query.execute(
        'conv-1',
        MESSAGE_PAGE,
        'prof-1',
        undefined,
        true,
      );

      expect(mockPrisma.message.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { conversationId: 'conv-1' } }),
      );
      expect(result[0]).toMatchObject({ id: 'n1', kind: 'ADMIN_GRANTED' });
    });

    it('reads strictly before the message it is given, after a clear', async () => {
      const clearedAt = new Date('2026-10-01T00:00:00.000Z');
      mockPrisma.participant.findFirst.mockResolvedValue({ clearedAt });
      mockPrisma.message.findMany.mockResolvedValue([]);
      const at = new Date('2026-10-18T11:00:00.000Z');

      await query.execute('conv-1', MESSAGE_PAGE, 'prof-1', {
        createdAt: at,
        id: 'm2',
      });

      expect(mockPrisma.message.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            conversationId: 'conv-1',
            kind: 'USER',
            createdAt: { gt: clearedAt },
            OR: [
              { createdAt: { lt: at } },
              { createdAt: at, id: { lt: 'm2' } },
            ],
          },
          take: MESSAGE_PAGE,
        }),
      );
    });
  });

  it('shows someone blocked either way as unavailable in what they wrote, quoted or reacted with', async () => {
    mockPrisma.participant.findFirst.mockResolvedValue({});
    mockPrisma.profile.findUnique.mockResolvedValue({ userId: 'user-1' });
    mockPrisma.message.findMany.mockResolvedValue([
      {
        id: 'm2',
        content: 'enc_b',
        senderId: 'me',
        sender: { id: 'me', username: 'me', avatar: null },
        replyTo: { senderId: 'bob', sender: { id: 'bob', username: 'bob' } },
        reactions: [
          { profileId: 'bob', profile: { username: 'bob' } },
          { profileId: 'dan', profile: { username: 'dan' } },
        ],
      },
      {
        id: 'm1',
        content: 'enc_a',
        senderId: 'bob',
        sender: { id: 'bob', username: 'bob', avatar: '/b.jpg' },
      },
    ]);
    mockPrisma.block.findMany.mockResolvedValue([
      { blockerId: 'bob', blockedId: 'me' },
    ]);

    const [first, second] = (await query.execute('conv-1', 50, 'me')) as any[];

    expect(first.sender).toEqual({
      id: 'bob',
      username: null,
      avatar: null,
      unavailable: true,
    });
    expect(second.sender.username).toBe('me');
    expect(second.replyTo.sender).toEqual({
      id: 'bob',
      username: null,
      unavailable: true,
    });
    expect(second.reactions[0].profile).toEqual({
      username: null,
      unavailable: true,
    });
    expect(second.reactions[1].profile).toEqual({ username: 'dan' });
    expect(mockPrisma.block.findMany).toHaveBeenCalledTimes(1);
  });

  it('shows a shared post its reader may not open as unavailable', async () => {
    mockPrisma.participant.findFirst.mockResolvedValue({});
    mockPrisma.profile.findUnique.mockResolvedValue({ userId: 'user-1' });
    mockPrisma.message.findMany.mockResolvedValue([
      {
        id: 'm1',
        content: 'enc_a',
        senderId: 'dan',
        sender: { id: 'dan', username: 'dan', avatar: null },
        post: {
          id: 'post-bob',
          profileId: 'bob',
          moderationStatus: 'VISIBLE',
          deletedAt: null,
          profile: { id: 'bob', username: 'bob' },
        },
      },
    ]);
    const read = async () =>
      ((await query.execute('conv-1', 50, 'me')) as any[])[0];
    expect((await read()).post.id).toBe('post-bob');

    mockPrisma.message.findMany.mockResolvedValue([
      {
        id: 'm1',
        content: 'enc_a',
        senderId: 'dan',
        sender: { id: 'dan', username: 'dan', avatar: null },
        post: { id: 'post-bob', profileId: 'bob', profile: { id: 'bob' } },
      },
    ]);
    mockPrisma.post.findMany.mockResolvedValue([]);
    const m = await read();

    expect(m.post).toBeNull();
    // Asked by the rule that opens a post: no block, and followers alone for
    // a private Profile.
    const [[{ where }]] = mockPrisma.post.findMany.mock.calls.slice(-1);
    const [, { OR }] = where.AND;
    expect(OR[0]).toEqual({ profileId: 'me' });
    expect(OR[1].profile.AND[0]).toMatchObject({
      blockedBy: { none: { blockerId: 'me' } },
    });
    expect(m.sender.username).toBe('dan');
  });

  it('shows nothing of the post of a deleted message', async () => {
    mockPrisma.participant.findFirst.mockResolvedValue({});
    mockPrisma.message.findMany.mockResolvedValue([
      {
        id: 'm1',
        content: '',
        senderId: 'me',
        isDeleted: true,
        postId: 'post-1',
        post: { id: 'post-1', profileId: 'me', moderationStatus: 'VISIBLE' },
      },
    ]);

    const [message] = (await query.execute('conv-1', 50, 'me')) as any[];

    expect(message.post).toBeNull();
  });

  describe('a story shared in a message', () => {
    const HOUR = 3_600_000;
    const sharing = (id: string, over: object = {}) => ({
      id: `m-${id}`,
      content: 'enc_look',
      senderId: 'dan',
      storyId: id,
      story: {
        id,
        profileId: 'bob',
        expiresAt: new Date(Date.now() - HOUR),
        url: `/uploads/${id}.jpg`,
        thumbnailUrl: `/uploads/${id}_t.webp`,
        ...over,
      },
    });
    const later = { expiresAt: new Date(Date.now() + HOUR) };
    const stories = [
      sharing('running', later),
      sharing('running-held', later),
      sharing('ended'),
      sharing('held'),
      sharing('mine', { profileId: 'me' }),
      sharing('not-for-me', { ...later, moderationStatus: 'HIDDEN' }),
      { ...sharing('deleted', { profileId: 'me' }), isDeleted: true },
    ];

    beforeEach(() => {
      mockPrisma.participant.findFirst.mockResolvedValue({});
      mockPrisma.message.findMany.mockResolvedValue([...stories].reverse());
      mockPrisma.story.findMany.mockImplementation(async ({ where }) =>
        stories
          .map(({ story }) => story)
          .filter(({ id }) => where.id.in.includes(id)),
      );
      mockPrisma.highlightStory.findMany.mockResolvedValue(
        ['held', 'running-held'].map((storyId) => ({
          storyId,
          highlight: { profileId: 'bob' },
        })),
      );
    });

    it('goes only to whoever may still see it; the message stays, with no address of it', async () => {
      const shown = (await query.execute('conv-1', 50, 'me')) as any[];

      expect(
        shown.map((m) => [m.storyId, m.story?.id, m.story?.openAfterEnd]),
      ).toEqual([
        ['running', 'running', false],
        ['running-held', 'running-held', true],
        ['ended', undefined, undefined],
        ['held', 'held', true],
        ['mine', 'mine', true],
        ['not-for-me', undefined, undefined],
        ['deleted', undefined, undefined],
      ]);
      expect(JSON.stringify(shown)).not.toContain('/uploads/ended');
      expect(JSON.stringify(shown)).not.toContain('/uploads/not-for-me');
      expect(shown[2].content).toBe('decrypted_enc_look');
      // One question for the whole page, not one a message.
      expect(mockPrisma.story.findMany).toHaveBeenCalledOnce();
      expect(mockPrisma.highlightStory.findMany).toHaveBeenCalledOnce();
    });

    it('is told to no one when it is not known who reads', async () => {
      const shown = (await query.execute('conv-1', 50)) as any[];
      expect(shown.every((m) => m.story === null)).toBe(true);
      expect(mockPrisma.story.findMany).not.toHaveBeenCalled();
    });
  });
});
