import { MENTION_LIMIT_CAPTION } from '@circlesfera/shared';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { Visibility } from '@prisma/client';
import type { Queue } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeProfileFindMany } from '../../common/testing/fake-profile-lookup.js';
import type { OutboxService } from '../../outbox/outbox.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { captionMentions } from '../caption-mentions.js';
import {
  PostDistributionService,
  UNCHECKED_MODERATION_RETRY,
} from './post-distribution.service.js';

describe('PostDistributionService', () => {
  let service: PostDistributionService;
  let mockPrisma: {
    profile: { findMany: ReturnType<typeof vi.fn> };
    follow: { findMany: ReturnType<typeof vi.fn> };
    post: { findUnique: ReturnType<typeof vi.fn> };
    postTag: { findMany: ReturnType<typeof vi.fn> };
    postCollaborator: { findUnique: ReturnType<typeof vi.fn> };
  };
  let mockEventEmitter: { emit: ReturnType<typeof vi.fn> };
  let mockAiQueue: { add: ReturnType<typeof vi.fn> };
  let mockFeedFanoutQueue: { add: ReturnType<typeof vi.fn> };
  const mockOutbox = { enqueue: vi.fn(), triggerImmediatePublish: vi.fn() };

  beforeEach(() => {
    mockPrisma = {
      profile: { findMany: vi.fn() },
      follow: { findMany: vi.fn().mockResolvedValue([]) },
      post: { findUnique: vi.fn() },
      // No tags unless a test says so.
      postTag: { findMany: vi.fn().mockResolvedValue([]) },
      postCollaborator: { findUnique: vi.fn().mockResolvedValue(null) },
    };
    mockEventEmitter = { emit: vi.fn() };
    mockAiQueue = { add: vi.fn().mockResolvedValue({}) };
    mockFeedFanoutQueue = { add: vi.fn().mockResolvedValue({}) };

    service = new PostDistributionService(
      mockPrisma as unknown as PrismaService,
      mockEventEmitter as unknown as EventEmitter2,
      mockAiQueue as unknown as Queue,
      mockFeedFanoutQueue as unknown as Queue,
      mockOutbox as unknown as OutboxService,
    );
  });

  it('enqueues AI jobs and fan-out for public posts', async () => {
    const post = {
      id: 'post-1',
      profileId: 'author-1',
      visibility: Visibility.PUBLIC,
      media: [
        { url: 'https://cdn/image.jpg', thumbnailUrl: 'https://cdn/thumb.jpg' },
      ],
    };

    await service.dispatchPostPublished(post, {
      caption: 'Look at this photo',
    });

    // Each with an id of its own: asked twice, it is queued once.
    expect(mockAiQueue.add).toHaveBeenCalledWith(
      'generate-embedding',
      { postId: 'post-1', text: 'Look at this photo' },
      { jobId: 'published-generate-embedding-post-1' },
    );
    expect(mockAiQueue.add).toHaveBeenCalledWith(
      'moderate-content',
      {
        targetId: 'post-1',
        text: 'Look at this photo',
        targetType: 'POST',
        mediaUrls: ['https://cdn/thumb.jpg'],
      },
      { jobId: 'published-moderate-content-post-1' },
    );
    expect(mockAiQueue.add).toHaveBeenCalledWith(
      'generate-alt-text',
      { postId: 'post-1' },
      { jobId: 'published-generate-alt-text-post-1' },
    );
    expect(mockFeedFanoutQueue.add).toHaveBeenCalledWith(
      'distribute',
      { postId: 'post-1', authorId: 'author-1' },
      { jobId: 'published-distribute-post-1' },
    );
  });

  it('keeps checking a post published while automatic moderation did not answer, until it does', async () => {
    const post = {
      id: 'post-2',
      profileId: 'author-1',
      visibility: Visibility.PUBLIC,
      media: [],
    };

    await service.dispatchPostPublished(post, {
      caption: 'Published while the check was down',
      moderationUnchecked: true,
    });

    expect(mockAiQueue.add).toHaveBeenCalledWith(
      'moderate-content',
      {
        targetId: 'post-2',
        text: 'Published while the check was down',
        targetType: 'POST',
        mediaUrls: [],
      },
      {
        jobId: 'published-moderate-content-post-2',
        ...UNCHECKED_MODERATION_RETRY,
      },
    );
    expect(UNCHECKED_MODERATION_RETRY.attempts).toBeGreaterThan(4);
  });

  it('does not enqueue feed fanout for private posts', async () => {
    const post = {
      id: 'post-2',
      profileId: 'author-1',
      visibility: Visibility.PRIVATE,
      media: [],
    };

    await service.dispatchPostPublished(post);

    expect(mockFeedFanoutQueue.add).not.toHaveBeenCalled();
    expect(mockAiQueue.add).toHaveBeenCalledTimes(3);
  });

  it('tells each tagged Profile, and where to approve a tag waiting for it', async () => {
    mockPrisma.postTag.findMany.mockResolvedValue([
      { profileId: 'shown-1', status: 'SHOWN' },
      { profileId: 'waits-1', status: 'PENDING' },
    ]);

    await service.dispatchPostPublished({
      id: 'post-9',
      profileId: 'author-1',
      visibility: Visibility.PUBLIC,
    });

    expect(mockPrisma.postTag.findMany).toHaveBeenCalledWith({
      where: { postId: 'post-9', profileId: { not: 'author-1' } },
      select: { profileId: true, status: true },
    });
    expect(mockEventEmitter.emit).toHaveBeenCalledWith('notification.create', {
      recipientId: 'shown-1',
      senderId: 'author-1',
      type: 'MENTION',
      postId: 'post-9',
      notice: { key: 'tagged_in_post' },
      targetType: 'tag',
      targetId: 'post-9',
    });
    expect(mockEventEmitter.emit).toHaveBeenCalledWith('notification.create', {
      recipientId: 'waits-1',
      senderId: 'author-1',
      type: 'MENTION',
      postId: 'post-9',
      notice: { key: 'tag_pending' },
      targetType: 'tag_pending',
      targetId: 'post-9',
    });
  });

  it('resolves mentions and emits notification events excluding self', async () => {
    mockPrisma.profile.findMany.mockResolvedValue([
      { id: 'user-2', username: 'user2' },
      { id: 'user-3', username: 'user3' },
    ]);

    const post = {
      id: 'post-3',
      profileId: 'user-1',
      visibility: Visibility.PUBLIC,
    };

    await service.dispatchPostPublished(post, {
      caption: 'Hello @user2 and @user3',
      uniqueMentions: ['user2', 'user3'],
    });

    expect(mockPrisma.profile.findMany).toHaveBeenCalledWith({
      where: {
        username: { in: ['user2', 'user3'], mode: 'insensitive' },
        id: { not: 'user-1' },
      },
      select: { id: true, username: true },
    });

    expect(mockEventEmitter.emit).toHaveBeenCalledTimes(2);
    expect(mockEventEmitter.emit).toHaveBeenCalledWith('notification.create', {
      recipientId: 'user-2',
      senderId: 'user-1',
      type: 'MENTION',
      postId: 'post-3',
      notice: { key: 'mentioned_in_post' },
      targetType: 'post',
      targetId: 'post-3',
    });
  });

  it('tells no one who takes mentions only from those they follow, or from nobody', async () => {
    mockPrisma.profile.findMany
      .mockResolvedValueOnce([
        { id: 'user-2', username: 'user2' },
        { id: 'user-3', username: 'user3' },
        { id: 'user-4', username: 'user4' },
      ])
      .mockResolvedValueOnce([
        { id: 'user-2', mentionsFrom: 'FOLLOWING' },
        { id: 'user-3', mentionsFrom: 'NOBODY' },
        { id: 'user-4', mentionsFrom: 'FOLLOWING' },
      ]);
    // user-4 follows the author; user-2 does not.
    mockPrisma.follow.findMany.mockResolvedValueOnce([
      { followerId: 'user-4' },
    ]);

    await service.dispatchPostPublished(
      { id: 'post-5', profileId: 'user-1', visibility: Visibility.PUBLIC },
      {
        caption: 'Hi @user2 @user3 @user4',
        uniqueMentions: ['user2', 'user3', 'user4'],
      },
    );

    expect(mockEventEmitter.emit).toHaveBeenCalledTimes(1);
    expect(mockEventEmitter.emit).toHaveBeenCalledWith(
      'notification.create',
      expect.objectContaining({ recipientId: 'user-4' }),
    );
  });

  describe('a mention, whatever the case it is written in', () => {
    const profiles = [
      { id: 'ana-id', username: 'Ana' },
      { id: 'dot-id', username: 'john.doe' },
      { id: 'author-1', username: 'author' },
    ];
    const publish = (caption: string) =>
      service.dispatchPostPublished(
        { id: 'post-6', profileId: 'author-1', visibility: Visibility.PUBLIC },
        { caption, uniqueMentions: captionMentions(caption) },
      );
    const mentioned = () =>
      mockEventEmitter.emit.mock.calls
        .filter(([, p]) => p.type === 'MENTION')
        .map(([, p]) => p.recipientId);

    beforeEach(() => {
      mockPrisma.profile.findMany.mockImplementation(
        fakeProfileFindMany(profiles),
      );
    });

    it.each(['@ana', '@ANA', '@Ana'])(
      'reaches Ana when written %s',
      async (caption) => {
        await publish(`hola ${caption}`);

        expect(mentioned()).toEqual(['ana-id']);
      },
    );

    it('reaches Ana once when written in several cases', async () => {
      await publish('@ana @ANA y @Ana');

      expect(mentioned()).toEqual(['ana-id']);
    });

    it('does not read an underscore as any character: @john_doe is not john.doe', async () => {
      await publish('hola @john_doe');

      expect(mentioned()).toEqual([]);
    });

    it('reaches nobody from an e-mail address, and Ana in brackets or before a stop', async () => {
      await publish('escribe a ana@gmail.com');
      expect(mentioned()).toEqual([]);

      for (const caption of ['(@ana)', 'gracias @ana.', '@ana, hola']) {
        mockEventEmitter.emit.mockClear();
        await publish(caption);
        expect(mentioned()).toEqual(['ana-id']);
      }
    });
  });

  describe(`a caption tells its first ${MENTION_LIMIT_CAPTION} names`, () => {
    const askedFor = () =>
      mockPrisma.profile.findMany.mock.calls.map(
        ([args]) => args.where.username.in,
      );
    const publish = (caption: string) =>
      service.dispatchPostPublished(
        { id: 'post-7', profileId: 'author-1', visibility: Visibility.PUBLIC },
        { caption, uniqueMentions: captionMentions(caption) },
      );

    beforeEach(() => {
      mockPrisma.profile.findMany.mockResolvedValue([]);
    });

    it('looks up 20 of 21 names once, a name repeated in another case counted once', async () => {
      const names = Array.from({ length: 21 }, (_, i) => `user${i + 1}`);

      await publish(`@USER1 ${names.map((n) => `@${n}`).join(' ')}`);

      expect(askedFor()).toEqual([
        ['USER1', ...names.slice(1, MENTION_LIMIT_CAPTION)],
      ]);
      expect(askedFor()[0]).toHaveLength(20);
    });
  });

  it('writes down with the post that it has to be sent out, and sends it after', async () => {
    const tx = {} as never;

    await service.recordPublished(tx, 'post-1', { moderationUnchecked: true });

    expect(mockOutbox.enqueue).toHaveBeenCalledWith(tx, {
      queueName: 'posts-processing',
      eventName: 'post-published',
      payload: { postId: 'post-1', moderationUnchecked: true },
      options: { jobId: 'post-published-post-1' },
    });
    expect(mockOutbox.triggerImmediatePublish).not.toHaveBeenCalled();
    service.sendRecorded();
    expect(mockOutbox.triggerImmediatePublish).toHaveBeenCalled();
  });

  it.each([
    [
      'who was invited to it by then',
      { invitedAt: new Date('2026-05-01T10:00:00.000Z') },
      { invitedAt: '2026-05-01T10:00:00.000Z' },
    ],
    ['nobody when nobody was', null, {}],
  ])(
    'writes down, with the publication of a scheduled post, %s',
    async (_what, invited, kept) => {
      const findUnique = vi.fn().mockResolvedValue(invited);
      await service.recordPublished(
        { postCollaborator: { findUnique } } as never,
        'post-1',
        { wasScheduled: true },
      );
      expect(findUnique).toHaveBeenCalledWith({
        where: { postId: 'post-1', status: 'PENDING' },
        select: { invitedAt: true },
      });
      expect(mockOutbox.enqueue.mock.lastCall?.[1].payload).toEqual({
        postId: 'post-1',
        moderationUnchecked: false,
        ...kept,
      });
    },
  );

  it('tells the invited co-author once a scheduled post is published', async () => {
    mockPrisma.postCollaborator.findUnique.mockResolvedValue({
      profileId: 'ana',
    });
    const post = {
      id: 'post-9',
      profileId: 'author-1',
      visibility: Visibility.PUBLIC,
    };

    // Shared at once, the invitation itself told them.
    await service.dispatchPostPublished(post);
    expect(mockEventEmitter.emit).not.toHaveBeenCalled();

    await service.dispatchPostPublished(post, {
      invitedAt: '2026-05-01T10:00:00.000Z',
    });
    expect(mockPrisma.postCollaborator.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          postId: 'post-9',
          invitedAt: new Date('2026-05-01T10:00:00.000Z'),
          status: 'PENDING',
        },
      }),
    );
    expect(mockEventEmitter.emit).toHaveBeenCalledWith('notification.create', {
      recipientId: 'ana',
      senderId: 'author-1',
      type: 'COLLAB_INVITE',
      notice: { key: 'collab_invited' },
      postId: 'post-9',
    });
  });

  it('tells nobody until all it needs is known, so trying again tells once', async () => {
    mockPrisma.profile.findMany.mockResolvedValue([
      { id: 'user-2', username: 'user2' },
    ]);
    mockPrisma.postTag.findMany.mockRejectedValueOnce(new Error('database'));
    const send = () =>
      service.dispatchPostPublished(
        { id: 'post-8', profileId: 'user-1', visibility: Visibility.PUBLIC },
        { caption: '@user2', uniqueMentions: ['user2'] },
      );

    await expect(send()).rejects.toThrow('database');
    expect(mockEventEmitter.emit).not.toHaveBeenCalled();

    await send();
    expect(mockEventEmitter.emit).toHaveBeenCalledTimes(1);
  });

  describe('a published post, sent out', () => {
    const shown = {
      deletedAt: null,
      archivedAt: null,
      moderationStatus: 'VISIBLE',
    };

    it('is read as it was saved', async () => {
      mockPrisma.post.findUnique.mockResolvedValue({
        id: 'post-4',
        profileId: 'author-1',
        visibility: Visibility.FOLLOWERS,
        caption: 'Hola @ana y @ana.b',
        ...shown,
        media: [
          // The processed media wins over the address saved with the post.
          {
            url: 'https://cdn/raw.mp4',
            thumbnailUrl: null,
            media: {
              url: 'https://cdn/v.mp4',
              thumbnailUrl: 'https://cdn/v.jpg',
            },
          },
          { url: 'https://cdn/2.jpg', thumbnailUrl: null, media: null },
        ],
      });
      mockPrisma.profile.findMany.mockResolvedValue([
        { id: 'ana-id', username: 'ana' },
      ]);

      await service.sendOut('post-4', { moderationUnchecked: true });

      expect(mockAiQueue.add).toHaveBeenCalledWith(
        'moderate-content',
        {
          targetId: 'post-4',
          text: 'Hola @ana y @ana.b',
          targetType: 'POST',
          mediaUrls: ['https://cdn/v.jpg', 'https://cdn/2.jpg'],
        },
        expect.objectContaining(UNCHECKED_MODERATION_RETRY),
      );
      expect(mockFeedFanoutQueue.add).toHaveBeenCalledWith(
        'distribute',
        { postId: 'post-4', authorId: 'author-1' },
        expect.anything(),
      );
      expect(mockPrisma.profile.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            username: { in: ['ana', 'ana.b'], mode: 'insensitive' },
            id: { not: 'author-1' },
          },
        }),
      );
      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        'notification.create',
        expect.objectContaining({ recipientId: 'ana-id', type: 'MENTION' }),
      );
    });

    it.each([
      ['deleted', { deletedAt: new Date() }],
      ['archived', { archivedAt: new Date() }],
      ['hidden by a check', { moderationStatus: 'HIDDEN' }],
      ['removed by staff', { moderationStatus: 'REMOVED' }],
    ])('is checked, and nobody is told, once %s', async (_what, state) => {
      mockPrisma.post.findUnique.mockResolvedValue({
        id: 'post-4',
        profileId: 'author-1',
        visibility: Visibility.PUBLIC,
        caption: 'Hola @ana',
        ...shown,
        ...state,
        media: [],
      });
      mockPrisma.profile.findMany.mockResolvedValue([
        { id: 'ana-id', username: 'ana' },
      ]);

      await service.sendOut('post-4');

      expect(mockAiQueue.add).toHaveBeenCalledWith(
        'moderate-content',
        expect.objectContaining({ targetId: 'post-4' }),
        expect.anything(),
      );
      expect(mockEventEmitter.emit).not.toHaveBeenCalled();
    });

    it('does nothing for a post deleted before it went out', async () => {
      mockPrisma.post.findUnique.mockResolvedValue(null);

      await service.sendOut('gone');

      expect(mockAiQueue.add).not.toHaveBeenCalled();
      expect(mockFeedFanoutQueue.add).not.toHaveBeenCalled();
    });
  });

  it('checks an edited caption again with the moderation job', async () => {
    await service.moderateEditedCaption('post-9', 'a new caption');

    expect(mockAiQueue.add).toHaveBeenCalledWith('moderate-content', {
      targetId: 'post-9',
      text: 'a new caption',
      targetType: 'POST',
    });
  });

  it('embeds an edited caption again, and so gives its topic again', async () => {
    await service.reembedEditedCaption('post-9', 'a new caption');

    expect(mockAiQueue.add).toHaveBeenCalledWith('generate-embedding', {
      postId: 'post-9',
      text: 'a new caption',
    });
  });
});
