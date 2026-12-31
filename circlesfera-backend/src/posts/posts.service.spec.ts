/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { ErrorCode, POST_SHAPES, PROFILE_PINS_MAX } from '@circlesfera/shared';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, type TestingModule } from '@nestjs/testing';
import { ContentRating, Visibility } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AIService } from '../ai/ai.service.js';
import { AnalyticsService } from '../analytics/analytics.service.js';
import { assertVideoUrlDuration } from '../common/utils/media-duration.util.js';
import { PaidPostsService } from '../feed/paid-posts.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StudioTemplatesService } from '../studio-templates/studio-templates.service.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import { StoredFilesService } from '../uploads/services/stored-files.service.js';
import { UploadsService } from '../uploads/uploads.service.js';
import type { CreatePostDto } from './dto/create-post.dto.js';
import { PostEditingService } from './post-editing.service.js';
import { PostPublishingService } from './post-publishing.service.js';
import { PostsService } from './posts.service.js';
import { FrameCoverService } from './services/frame-cover.service.js';
import { PostDistributionService } from './services/post-distribution.service.js';

// Every file in these tests is the sending Profile's own unless a test says so.
const mockStoredFiles = {
  assertOwnedBy: vi.fn().mockResolvedValue(undefined),
  record: vi.fn().mockResolvedValue(undefined),
  release: vi.fn().mockResolvedValue([]),
  // No video has its stream made yet unless a test says so.
  streamsOf: vi.fn().mockResolvedValue(new Map()),
  detachDeleted: vi.fn().mockResolvedValue(undefined),
};

// Every address is of this storage unless a test says so.
const mockUploads = { ownsUrl: vi.fn((_url: string) => true) };
/** A video kept on this server's own disk. */
const LOCAL_VIDEO = '/uploads/3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.mp4';

vi.mock('../common/utils/media-duration.util.js', async (actual) => ({
  ...(await actual<typeof import('../common/utils/media-duration.util.js')>()),
  assertVideoUrlDuration: vi.fn().mockResolvedValue(undefined),
}));

describe('PostsService', () => {
  let service: PostsService;
  let publishing: PostPublishingService;
  let editing: PostEditingService;

  const mockPrismaService = {
    user: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
    },
    adminIdentity: { findUnique: vi.fn().mockResolvedValue(null) },
    block: {
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
    },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    // No word muted unless a test says so.
    feedMutedKeyword: { findMany: vi.fn().mockResolvedValue([]) },
    // No ad shows the post unless a test says so.
    ad: { findMany: vi.fn().mockResolvedValue([]) },
    // No comment unless a test says so.
    comment: { findMany: vi.fn().mockResolvedValue([]) },
    post: {
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    profile: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    postCollaborator: {
      findUnique: vi.fn(),
      // No pin as collaborator unless a test says so.
      findMany: vi.fn().mockResolvedValue([]),
    },
    follow: {
      // The viewer follows no one unless a test says so.
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn(),
    },
    postMedia: {
      createMany: vi.fn(),
      create: vi.fn(),
    },
    hashtag: {
      upsert: vi.fn().mockResolvedValue({ id: 'hash-1', name: 'world' }),
    },
    postHashtag: {
      create: vi.fn(),
    },
    place: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
    audio: {
      findUnique: vi.fn(),
    },
    userSettings: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
  };

  const mockAIService = {
    generateEmbedding: vi.fn(() => [0.1, 0.2, 0.3]),
    moderateContent: vi.fn().mockResolvedValue({
      isSafe: true,
      categories: {},
      reason: 'Safe content',
    }),
  };

  const mockPostDistributionService = {
    recordPublished: vi.fn().mockResolvedValue(undefined),
    sendRecorded: vi.fn(),
    moderateEditedCaption: vi.fn().mockResolvedValue(undefined),
    reembedEditedCaption: vi.fn().mockResolvedValue(undefined),
  };

  // Asks for the image of a chosen cover.
  const mockMakeCover = vi.fn();
  const mockFrameCover = {
    choose: vi.fn(async () => mockMakeCover),
    chooseImage: vi.fn(),
    assertImage: vi.fn(),
    assertImageFor: vi.fn(),
  };
  const mockEventEmitter = { emit: vi.fn() };
  const mockStudioTemplates = {
    usable: vi.fn(async (_profileId: string, id: string) => ({ id })),
  };

  // Nothing paid for among the Frames, unless a test says so.
  const mockPaidPosts = {
    among: vi.fn<PaidPostsService['among']>(async (posts) => posts),
  };

  const mockAnalyticsService = {
    trackPostView: vi.fn().mockResolvedValue(undefined),
  };

  const mockSystemSettingsService = {
    isEnabled: vi.fn(async () => true),
  };

  beforeEach(async () => {
    vi.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PostsService,
        PostPublishingService,
        PostEditingService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: StoredFilesService, useValue: mockStoredFiles },
        { provide: AIService, useValue: mockAIService },
        {
          provide: AnalyticsService,
          useValue: mockAnalyticsService,
        },
        {
          provide: SystemSettingsService,
          useValue: mockSystemSettingsService,
        },
        {
          provide: PostDistributionService,
          useValue: mockPostDistributionService,
        },
        { provide: FrameCoverService, useValue: mockFrameCover },
        { provide: EventEmitter2, useValue: mockEventEmitter },
        { provide: StudioTemplatesService, useValue: mockStudioTemplates },
        { provide: PaidPostsService, useValue: mockPaidPosts },
        { provide: UploadsService, useValue: mockUploads },
      ],
    }).compile();

    service = module.get<PostsService>(PostsService);
    publishing = module.get(PostPublishingService);
    editing = module.get(PostEditingService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    it("refuses another Profile's stored file before creating anything", async () => {
      mockStoredFiles.assertOwnedBy.mockRejectedValueOnce(
        new Error('FILE_NOT_OWNED'),
      );
      const media = [
        {
          url: '/uploads/a.jpg',
          standardUrl: '/uploads/b.webp',
          thumbnailUrl: '/uploads/c.webp',
          type: 'IMAGE',
        },
      ];

      await expect(
        publishing.create('user-1', { caption: 'x', media } as never),
      ).rejects.toThrow('FILE_NOT_OWNED');
      expect(mockStoredFiles.assertOwnedBy).toHaveBeenCalledWith('user-1', [
        '/uploads/a.jpg',
        '/uploads/b.webp',
        '/uploads/c.webp',
      ]);
      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
    });

    it.each(['POST', 'FRAME'] as const)(
      'takes the videos of a %s only from its own storage, each of them, before reading any',
      async (type) => {
        vi.mocked(assertVideoUrlDuration).mockClear();
        const own = 'https://cdn/own.mp4';
        mockUploads.ownsUrl.mockImplementation((url) => url === own);
        const media = [
          { url: own, type: 'video' },
          { url: 'https://cdn/other.mp4', type: 'VIDEO' },
        ];
        try {
          await expect(
            publishing.create('user-1', { type, media }),
          ).rejects.toThrow('POST_MEDIA_NOT_OURS');
        } finally {
          mockUploads.ownsUrl.mockImplementation(() => true);
        }
        expect(assertVideoUrlDuration).not.toHaveBeenCalled();
        expect(mockAIService.moderateContent).not.toHaveBeenCalled();
        expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
      },
    );

    it('throws ForbiddenException when content posting is disabled', async () => {
      mockSystemSettingsService.isEnabled.mockResolvedValueOnce(false);
      await expect(
        publishing.create('user-1', { caption: 'test' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('refuses a cover for a post that is not a frame, before creating it', async () => {
      await expect(
        publishing.create('user-1', { caption: 'test', coverTimeMs: 1000 }),
      ).rejects.toThrow('Only a frame has a cover to choose');
      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
      expect(mockFrameCover.choose).not.toHaveBeenCalled();
    });

    it('refuses a cover image for a post that is not a frame, before creating it', async () => {
      await expect(
        publishing.create('user-1', {
          caption: 'test',
          coverImageUrl: '/uploads/cover.webp',
        }),
      ).rejects.toThrow('Only a frame has a cover to choose');
      expect(mockFrameCover.assertImage).not.toHaveBeenCalled();
      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
      expect(mockFrameCover.chooseImage).not.toHaveBeenCalled();
    });

    it('refuses a frame whose cover image cannot be used, before creating it', async () => {
      mockFrameCover.assertImage.mockRejectedValueOnce(
        new Error('FRAME_COVER_IMAGE_INVALID'),
      );

      await expect(
        publishing.create('user-1', {
          type: 'FRAME',
          media: [{ url: 'https://vid.mp4', type: 'video' }],
          coverImageUrl: 'https://elsewhere.example/cover.jpg',
        }),
      ).rejects.toThrow('FRAME_COVER_IMAGE_INVALID');
      expect(mockFrameCover.assertImage).toHaveBeenCalledWith(
        'user-1',
        'https://elsewhere.example/cover.jpg',
      );
      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
      expect(mockFrameCover.chooseImage).not.toHaveBeenCalled();
    });

    it('validates audio track exists and resolves offset when audioId provided', async () => {
      mockPrismaService.audio.findUnique.mockResolvedValueOnce(null);
      await expect(
        publishing.create('user-1', { audioId: 'missing-audio' }),
      ).rejects.toThrow('AUDIO_NOT_FOUND');

      mockPrismaService.audio.findUnique.mockResolvedValueOnce({
        id: 'aud-1',
        duration: 45,
      });

      const mockTx = {
        post: {
          create: vi.fn().mockResolvedValue({ id: 'post-aud' }),
        },
        postMedia: { createMany: vi.fn(), create: vi.fn() },
        media: { create: vi.fn(), createMany: vi.fn() },
        hashtag: {
          createMany: vi.fn(),
          updateMany: vi.fn(),
          findMany: vi
            .fn()
            .mockResolvedValue([{ id: 'tag-1' }, { id: 'tag-2' }]),
        },
        postHashtag: { create: vi.fn(), createMany: vi.fn() },
      };
      mockPrismaService.$transaction.mockImplementation(async (cb) =>
        cb(mockTx),
      );
      mockPrismaService.post.findUniqueOrThrow.mockResolvedValueOnce({
        id: 'post-aud',
        media: [],
      });

      const result = await publishing.create('user-1', {
        audioId: 'aud-1',
        audioStartMs: 5000,
      });
      expect(result).toBeDefined();
      expect(mockTx.post.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            audioId: 'aud-1',
            audioStartMs: 5000,
            audioInVideo: false,
          }),
        }),
      );
    });

    it('credits the template a post was made with, only one its author may use', async () => {
      const created: Record<string, unknown>[] = [];
      const mockTx = {
        post: {
          create: vi
            .fn()
            .mockImplementation(
              async (args: { data: Record<string, unknown> }) => {
                created.push(args.data);
                return { id: 'post-tpl' };
              },
            ),
        },
        postMedia: { createMany: vi.fn(), create: vi.fn() },
        media: { create: vi.fn(), createMany: vi.fn() },
        hashtag: {
          createMany: vi.fn(),
          updateMany: vi.fn(),
          findMany: vi.fn().mockResolvedValue([]),
        },
        postHashtag: { create: vi.fn(), createMany: vi.fn() },
      };
      mockPrismaService.$transaction.mockImplementation(async (cb) =>
        cb(mockTx),
      );
      mockPrismaService.post.findUniqueOrThrow.mockResolvedValue({
        id: 'post-tpl',
        media: [],
      });
      const video = [{ url: 'https://cdn/v.mp4', type: 'video' }] as never;

      await publishing.create('user-1', { media: video, templateId: 'tpl-1' });
      await publishing.create('user-1', { media: video });
      expect(mockStudioTemplates.usable).toHaveBeenCalledWith(
        'user-1',
        'tpl-1',
      );
      expect(created.map((d) => d.templateId)).toEqual(['tpl-1', null]);

      mockStudioTemplates.usable.mockRejectedValueOnce(
        new Error('Template not found'),
      );
      await expect(
        publishing.create('user-1', { media: video, templateId: 'tpl-2' }),
      ).rejects.toThrow('Template not found');
      expect(mockTx.post.create).toHaveBeenCalledTimes(2);
    });

    it('keeps that the song is already in the video only for a post with a song and a video', async () => {
      const created: unknown[] = [];
      const mockTx = {
        post: {
          create: vi
            .fn()
            .mockImplementation(async (args: { data: unknown }) => {
              created.push(args.data);
              return { id: 'post-mix' };
            }),
        },
        postMedia: { createMany: vi.fn(), create: vi.fn() },
        media: { create: vi.fn(), createMany: vi.fn() },
        hashtag: {
          createMany: vi.fn(),
          updateMany: vi.fn(),
          findMany: vi.fn().mockResolvedValue([]),
        },
        postHashtag: { create: vi.fn(), createMany: vi.fn() },
      };
      mockPrismaService.$transaction.mockImplementation(async (cb) =>
        cb(mockTx),
      );
      mockPrismaService.post.findUniqueOrThrow.mockResolvedValue({
        id: 'post-mix',
        media: [],
      });
      mockPrismaService.audio.findUnique.mockResolvedValue({
        id: 'aud-1',
        duration: 45,
      });
      const video = [{ url: 'https://cdn/v.mp4', type: 'video' }] as never;
      const photo = [{ url: 'https://cdn/p.jpg', type: 'image' }] as never;

      await publishing.create('user-1', {
        audioId: 'aud-1',
        audioInVideo: true,
        media: video,
      });
      await publishing.create('user-1', { audioInVideo: true, media: video });
      await publishing.create('user-1', {
        audioId: 'aud-1',
        audioInVideo: true,
        media: photo,
      });

      expect(created[0]).toMatchObject({
        audioId: 'aud-1',
        audioInVideo: true,
      });
      // No song, or no video to have it in: played over, as before.
      expect(created[1]).toMatchObject({ audioInVideo: false });
      expect(created[2]).toMatchObject({ audioInVideo: false });
    });

    it('saves the place and its names inside the post transaction', async () => {
      const mockTx = {
        post: { create: vi.fn().mockResolvedValue({ id: 'post-place' }) },
        postMedia: { createMany: vi.fn(), create: vi.fn() },
        media: { create: vi.fn(), createMany: vi.fn() },
        hashtag: {
          createMany: vi.fn(),
          updateMany: vi.fn(),
          findMany: vi.fn().mockResolvedValue([]),
        },
        postHashtag: { create: vi.fn(), createMany: vi.fn() },
        place: {
          findUnique: vi.fn(),
          upsert: vi.fn().mockResolvedValue({
            id: 'place-1',
            name: 'Cádiz',
            fullName: 'Cádiz, España',
          }),
        },
        placeTranslation: { upsert: vi.fn() },
      };
      mockPrismaService.place.upsert.mockClear();
      mockPrismaService.$transaction.mockImplementation(async (cb) =>
        cb(mockTx),
      );
      mockPrismaService.post.findUniqueOrThrow.mockResolvedValueOnce({
        id: 'post-place',
        media: [],
      });

      await publishing.create('user-1', {
        place: {
          mapboxId: 'mapbox-1',
          name: 'Cádiz',
          fullName: 'Cádiz, España',
          latitude: 36.5,
          longitude: -6.3,
          translations: [{ locale: 'en', name: 'Cadiz' }],
        },
      });

      // Written through the transaction, so a failure leaves nothing behind.
      expect(mockTx.place.upsert).toHaveBeenCalledTimes(1);
      expect(mockTx.placeTranslation.upsert).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.place.upsert).not.toHaveBeenCalled();
      expect(mockTx.post.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ placeId: 'place-1' }),
        }),
      );
    });

    it('rejects FRAME when no media items provided', async () => {
      await expect(
        publishing.create('user-1', {
          type: 'FRAME',
          media: [],
        }),
      ).rejects.toThrow('FRAME_MEDIA_REQUIRED');
    });

    it('rejects a Frame that is not video', async () => {
      await expect(
        publishing.create('user-1', {
          type: 'FRAME',
          media: [{ url: 'url1', type: 'image' }],
        }),
      ).rejects.toThrow('FRAME_VIDEO_ONLY');
    });

    it('validates duration for FRAME video', async () => {
      const mockTx = {
        post: {
          create: vi.fn().mockResolvedValue({ id: 'frame-1' }),
        },
        postMedia: { createMany: vi.fn(), create: vi.fn() },
        media: { create: vi.fn(), createMany: vi.fn() },
        hashtag: {
          createMany: vi.fn(),
          updateMany: vi.fn(),
          findMany: vi
            .fn()
            .mockResolvedValue([{ id: 'tag-1' }, { id: 'tag-2' }]),
        },
        postHashtag: { create: vi.fn(), createMany: vi.fn() },
      };
      mockPrismaService.$transaction.mockImplementation(async (cb) =>
        cb(mockTx),
      );
      mockPrismaService.post.findUniqueOrThrow.mockResolvedValueOnce({
        id: 'frame-1',
        media: [{ url: 'https://vid.mp4', type: 'video' }],
      });

      await publishing.create('user-1', {
        type: 'FRAME',
        media: [{ url: 'https://vid.mp4', type: 'video' }],
        coverTimeMs: 2500,
      });

      expect(assertVideoUrlDuration).toHaveBeenCalledWith(
        'FRAME',
        'https://vid.mp4',
        expect.any(Function),
      );
      // The cover chosen while creating is written with the frame.
      expect(mockFrameCover.choose).toHaveBeenCalledWith(
        'frame-1',
        2500,
        mockTx,
      );
      expect(mockFrameCover.chooseImage).not.toHaveBeenCalled();
    });

    it('publishes a Frame with the stream and cover its video already has', async () => {
      const mockTx = {
        post: { create: vi.fn().mockResolvedValue({ id: 'frame-1' }) },
        postMedia: { createMany: vi.fn() },
        media: { createMany: vi.fn() },
      };
      mockPrismaService.$transaction.mockImplementation(async (cb) =>
        cb(mockTx),
      );
      mockPrismaService.post.findUniqueOrThrow.mockResolvedValueOnce({
        id: 'frame-1',
        media: [],
      });
      const stream = {
        standardUrl: '/uploads/v/master.m3u8',
        thumbnailUrl: '/uploads/v/thumb.jpg',
      };
      mockStoredFiles.streamsOf.mockResolvedValueOnce(
        new Map([[LOCAL_VIDEO, stream]]),
      );

      await publishing.create('user-1', {
        type: 'FRAME',
        media: [{ url: LOCAL_VIDEO, type: 'video' }],
        coverTimeMs: 2500,
      });

      // Looked for in the transaction that writes the rows.
      expect(mockStoredFiles.streamsOf).toHaveBeenCalledWith(mockTx, [
        LOCAL_VIDEO,
      ]);
      expect(mockTx.media.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            url: LOCAL_VIDEO,
            status: 'READY',
            ...stream,
          }),
        ],
      });
      expect(mockTx.postMedia.createMany).toHaveBeenCalledWith({
        data: [expect.objectContaining({ url: LOCAL_VIDEO, ...stream })],
      });
      // The cover the author chose is still asked for, over the made one.
      expect(mockFrameCover.choose).toHaveBeenCalledWith(
        'frame-1',
        2500,
        mockTx,
      );
    });

    it('takes the recording of a live as long as it is, and leaves the live without it in the same transaction', async () => {
      const mockTx = {
        post: { create: vi.fn().mockResolvedValue({ id: 'frame-1' }) },
        postMedia: { createMany: vi.fn() },
        media: { createMany: vi.fn() },
      };
      mockPrismaService.$transaction.mockImplementation(async (cb) =>
        cb(mockTx),
      );
      mockPrismaService.post.findUniqueOrThrow.mockResolvedValue({
        id: 'frame-1',
        media: [],
      });
      vi.mocked(assertVideoUrlDuration).mockClear();
      const stream = {
        standardUrl: '/uploads/v/master.m3u8',
        thumbnailUrl: '/uploads/v/thumb.jpg',
      };
      const frame = {
        type: 'FRAME' as const,
        media: [{ url: LOCAL_VIDEO, type: 'video' }],
      };
      const handOver = vi.fn(async () => undefined);
      // Kept on this server's disk, though another storage is in use.
      mockUploads.ownsUrl.mockImplementation(() => false);
      try {
        await publishing.create('user-1', frame, { stream, handOver });
      } finally {
        mockUploads.ownsUrl.mockImplementation(() => true);
      }

      expect(assertVideoUrlDuration).not.toHaveBeenCalled();
      expect(mockTx.postMedia.createMany).toHaveBeenCalledWith({
        data: [expect.objectContaining({ url: LOCAL_VIDEO, ...stream })],
      });
      expect(handOver).toHaveBeenCalledWith(mockTx, 'frame-1');

      // One that cannot be handed over makes no post.
      handOver.mockRejectedValueOnce(new Error('taken'));
      await expect(
        publishing.create('user-1', frame, { stream, handOver }),
      ).rejects.toThrow('taken');
    });

    it('makes the image chosen while creating the cover once the frame exists', async () => {
      const mockTx = {
        post: { create: vi.fn().mockResolvedValue({ id: 'frame-1' }) },
        postMedia: { createMany: vi.fn(), create: vi.fn() },
        media: { create: vi.fn(), createMany: vi.fn() },
        hashtag: {
          createMany: vi.fn(),
          updateMany: vi.fn(),
          findMany: vi.fn().mockResolvedValue([]),
        },
        postHashtag: { create: vi.fn(), createMany: vi.fn() },
      };
      mockPrismaService.$transaction.mockImplementation(async (cb) =>
        cb(mockTx),
      );
      mockPrismaService.post.findUniqueOrThrow.mockResolvedValueOnce({
        id: 'frame-1',
        media: [{ url: 'https://vid.mp4', type: 'video' }],
      });

      await publishing.create('user-1', {
        type: 'FRAME',
        media: [{ url: 'https://vid.mp4', type: 'video' }],
        coverImageUrl: '/uploads/cover.webp',
      });

      expect(mockFrameCover.assertImage).toHaveBeenCalledWith(
        'user-1',
        '/uploads/cover.webp',
      );
      expect(mockFrameCover.chooseImage).toHaveBeenCalledWith(
        'frame-1',
        '/uploads/cover.webp',
        mockTx,
      );
      expect(mockFrameCover.choose).not.toHaveBeenCalled();
    });

    it('keeps the shape chosen for a post, none when not chosen, and none for a Frame', async () => {
      const created = vi.fn().mockResolvedValue({ id: 'p' });
      const mockTx = {
        post: { create: created },
        postMedia: { createMany: vi.fn(), create: vi.fn() },
        media: { create: vi.fn(), createMany: vi.fn() },
        hashtag: {
          createMany: vi.fn(),
          updateMany: vi.fn(),
          findMany: vi.fn().mockResolvedValue([]),
        },
        postHashtag: { create: vi.fn(), createMany: vi.fn() },
      };
      mockPrismaService.$transaction.mockImplementation(async (cb) =>
        cb(mockTx),
      );
      mockPrismaService.post.findUniqueOrThrow.mockResolvedValue({
        id: 'p',
        media: [],
      });
      const shapeWritten = () => created.mock.calls.at(-1)?.[0].data.shape;

      for (const shape of POST_SHAPES) {
        await publishing.create('user-1', { caption: 'x', shape });
        expect(shapeWritten()).toBe(shape);
      }

      await publishing.create('user-1', { caption: 'x' });
      expect(shapeWritten()).toBeNull();

      const [, other] = POST_SHAPES;
      await publishing.create('user-1', {
        type: 'FRAME',
        media: [{ url: 'https://vid.mp4', type: 'video' }],
        shape: other,
      });
      expect(shapeWritten()).toBeNull();
    });

    it('validates duration for POST video media items', async () => {
      const mockTx = {
        post: {
          create: vi.fn().mockResolvedValue({ id: 'post-vid' }),
        },
        postMedia: { createMany: vi.fn(), create: vi.fn() },
        media: { create: vi.fn(), createMany: vi.fn() },
        hashtag: {
          createMany: vi.fn(),
          updateMany: vi.fn(),
          findMany: vi
            .fn()
            .mockResolvedValue([{ id: 'tag-1' }, { id: 'tag-2' }]),
        },
        postHashtag: { create: vi.fn(), createMany: vi.fn() },
      };
      mockPrismaService.$transaction.mockImplementation(async (cb) =>
        cb(mockTx),
      );
      mockPrismaService.post.findUniqueOrThrow.mockResolvedValueOnce({
        id: 'post-vid',
        media: [{ url: 'https://vid.mp4', type: 'video' }],
      });

      await publishing.create('user-1', {
        type: 'POST',
        media: [{ url: 'https://vid.mp4', type: 'video' }],
      });

      expect(assertVideoUrlDuration).toHaveBeenCalledWith(
        'POST',
        'https://vid.mp4',
        expect.any(Function),
      );
    });

    it('refuses, with its code, content the moderation flags', async () => {
      mockAIService.moderateContent.mockResolvedValueOnce({
        flagged: true,
        reason: 'Violates policy',
      });

      await expect(
        publishing.create('user-1', {
          caption: 'Bad content',
        }),
      ).rejects.toMatchObject({
        status: 400,
        response: expect.objectContaining({
          errorCode: 'CONTENT_BLOCKED_BY_MODERATION',
        }),
      });
    });

    it('publishes the post when automatic moderation does not answer, and has it checked later', async () => {
      mockAIService.moderateContent.mockRejectedValueOnce(
        new Error('401 Incorrect API key provided'),
      );
      const mockTx = {
        post: { create: vi.fn().mockResolvedValue({ id: 'unchecked-post' }) },
        postMedia: { createMany: vi.fn(), create: vi.fn() },
        media: { create: vi.fn(), createMany: vi.fn() },
        hashtag: {
          createMany: vi.fn(),
          updateMany: vi.fn(),
          findMany: vi.fn(),
        },
        postHashtag: { create: vi.fn(), createMany: vi.fn() },
      };
      mockPrismaService.$transaction.mockImplementation(async (cb) =>
        cb(mockTx),
      );
      mockPrismaService.post.findUniqueOrThrow.mockResolvedValueOnce({
        id: 'unchecked-post',
        media: [],
      });

      const result = await publishing.create('user-1', { caption: 'Hello' });

      expect(result).toMatchObject({ id: 'unchecked-post' });
      expect(mockPostDistributionService.recordPublished).toHaveBeenCalledWith(
        mockTx,
        'unchecked-post',
        {
          moderationUnchecked: true,
        },
      );
    });

    it('says the post was checked when automatic moderation answered', async () => {
      const mockTx = {
        post: { create: vi.fn().mockResolvedValue({ id: 'checked-post' }) },
        postMedia: { createMany: vi.fn(), create: vi.fn() },
        media: { create: vi.fn(), createMany: vi.fn() },
        hashtag: {
          createMany: vi.fn(),
          updateMany: vi.fn(),
          findMany: vi.fn(),
        },
        postHashtag: { create: vi.fn(), createMany: vi.fn() },
      };
      mockPrismaService.$transaction.mockImplementation(async (cb) =>
        cb(mockTx),
      );
      mockPrismaService.post.findUniqueOrThrow.mockResolvedValueOnce({
        id: 'checked-post',
        media: [],
      });

      await publishing.create('user-1', { caption: 'Hello' });

      expect(mockPostDistributionService.recordPublished).toHaveBeenCalledWith(
        mockTx,
        'checked-post',
        {
          moderationUnchecked: false,
        },
      );
    });

    it('supports scheduled posts and defers distribution', async () => {
      const futureDate = new Date(Date.now() + 60000).toISOString();
      const mockTx = {
        post: {
          create: vi.fn().mockResolvedValue({ id: 'scheduled-post' }),
        },
        postMedia: { createMany: vi.fn(), create: vi.fn() },
        media: { create: vi.fn(), createMany: vi.fn() },
        hashtag: {
          createMany: vi.fn(),
          updateMany: vi.fn(),
          findMany: vi
            .fn()
            .mockResolvedValue([{ id: 'tag-1' }, { id: 'tag-2' }]),
        },
        postHashtag: { create: vi.fn(), createMany: vi.fn() },
      };
      mockPrismaService.$transaction.mockImplementation(async (cb) =>
        cb(mockTx),
      );
      mockPrismaService.post.findUniqueOrThrow.mockResolvedValueOnce({
        id: 'scheduled-post',
        media: [],
        scheduledAt: new Date(futureDate),
        scheduledStatus: 'SCHEDULED',
      });

      const result = await publishing.create('user-1', {
        caption: 'Scheduled for later',
        scheduledAt: new Date(futureDate),
      });

      expect(result).toBeDefined();
      expect(
        mockPostDistributionService.recordPublished,
      ).not.toHaveBeenCalled();
    });

    it('should extract hashtags and mentions and run transaction', async () => {
      const profileId = 'user-1';
      const dto = {
        caption: 'Hello #world #alpha @user2',
        type: 'POST' as const,
        tags: [
          { profileId: 'tagged-user', x: 0.1, y: 0.2 },
          { profileId: 'approving-user', x: 0.3, y: 0.4 },
          { profileId: 'closed-user', x: 0.5, y: 0.6 },
        ],
        contentRating: ContentRating.GENERAL,
        visibility: Visibility.PUBLIC,
      };

      const mockTx = {
        post: {
          create: vi.fn().mockResolvedValue({ id: 'post-1' }),
          findUniqueOrThrow: vi
            .fn()
            .mockResolvedValue({ id: 'post-1', media: [] }),
        },
        postMedia: { createMany: vi.fn(), create: vi.fn() },
        media: { create: vi.fn(), createMany: vi.fn() },
        hashtag: {
          createMany: vi.fn(),
          updateMany: vi.fn(),
          findMany: vi
            .fn()
            .mockResolvedValue([{ id: 'tag-1' }, { id: 'tag-2' }]),
        },
        postHashtag: { create: vi.fn(), createMany: vi.fn() },
      };

      let sentInside = -1;
      mockPrismaService.$transaction.mockImplementation(async (callback) => {
        const done = await callback(mockTx);
        sentInside = mockPostDistributionService.sendRecorded.mock.calls.length;
        return done;
      });

      // Who lets the author tag them, and who approves tags by hand.
      mockPrismaService.profile.findMany.mockResolvedValueOnce([
        { id: 'tagged-user', tagsFrom: 'EVERYONE', manualTagApproval: false },
        { id: 'approving-user', tagsFrom: 'EVERYONE', manualTagApproval: true },
        { id: 'closed-user', tagsFrom: 'NOBODY', manualTagApproval: false },
      ]);
      mockPrismaService.post.findUniqueOrThrow.mockResolvedValueOnce({
        id: 'post-1',
        caption: 'Hello #world #alpha @user2',
        media: [],
        author: { profile: { username: 'user1' } },
        _count: { likes: 0, comments: 0 },
      });

      const _result = await publishing.create(profileId, dto);

      expect(mockTx.post.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            // The tag the Profile did not allow is left out; the one it
            // approves by hand waits for it.
            tags: {
              create: [
                { profileId: 'tagged-user', x: 0.1, y: 0.2, status: 'SHOWN' },
                {
                  profileId: 'approving-user',
                  x: 0.3,
                  y: 0.4,
                  status: 'PENDING',
                },
              ],
            },
          }),
        }),
      );
      // Hashtags are written in four batched statements, sorted by tag.
      expect(mockTx.hashtag.createMany).toHaveBeenCalledWith({
        data: [
          { tag: 'alpha', postCount: 0 },
          { tag: 'world', postCount: 0 },
        ],
        skipDuplicates: true,
      });
      expect(mockTx.hashtag.updateMany).toHaveBeenCalledWith({
        where: { tag: { in: ['alpha', 'world'] } },
        data: { postCount: { increment: 1 } },
      });
      expect(mockTx.postHashtag.createMany).toHaveBeenCalledWith({
        data: [
          { postId: 'post-1', hashtagId: 'tag-1' },
          { postId: 'post-1', hashtagId: 'tag-2' },
        ],
        skipDuplicates: true,
      });

      expect(mockPostDistributionService.recordPublished).toHaveBeenCalledWith(
        mockTx,
        'post-1',
        { moderationUnchecked: false },
      );
      // Sent only once the post is saved.
      expect(sentInside).toBe(0);
      expect(mockPostDistributionService.sendRecorded).toHaveBeenCalledTimes(1);
    });

    it('should create post with multiple media items', async () => {
      const profileId = 'user-1';
      const dto: CreatePostDto = {
        caption: 'Post with media',
        media: [
          { url: 'url1', type: 'image' },
          { url: 'url2', type: 'image' },
        ],
        type: 'POST',
      };

      const mockTx = {
        post: {
          create: vi.fn().mockResolvedValue({ id: 'post-1' }),
          findUniqueOrThrow: vi
            .fn()
            .mockResolvedValue({ id: 'post-1', media: [] }),
        },
        postMedia: { createMany: vi.fn(), create: vi.fn() },
        media: { create: vi.fn(), createMany: vi.fn() },
        hashtag: {
          createMany: vi.fn(),
          updateMany: vi.fn(),
          findMany: vi
            .fn()
            .mockResolvedValue([{ id: 'tag-1' }, { id: 'tag-2' }]),
        },
        postHashtag: { create: vi.fn(), createMany: vi.fn() },
      };

      mockPrismaService.$transaction.mockImplementation(
        async (
          callback: (tx: Partial<PrismaService>) => Promise<unknown>,
        ): Promise<unknown> =>
          callback(mockTx as unknown as Partial<PrismaService>),
      );

      mockPrismaService.post.findUniqueOrThrow.mockResolvedValueOnce({
        id: 'post-multi',
        caption: 'Multi media post',
        media: [{ id: 'm1' }, { id: 'm2' }],
        author: { profile: { username: 'user1' } },
        _count: { likes: 0, comments: 0 },
      });

      await publishing.create(profileId, dto);

      // One batched insert for Media and one for PostMedia, linked by the
      // ids generated before the inserts.
      expect(mockTx.media.createMany).toHaveBeenCalledTimes(1);
      expect(mockTx.postMedia.createMany).toHaveBeenCalledTimes(1);
      expect(mockTx.media.create).not.toHaveBeenCalled();
      expect(mockTx.postMedia.create).not.toHaveBeenCalled();

      const mediaRows = mockTx.media.createMany.mock.calls[0][0].data;
      const postMediaRows = mockTx.postMedia.createMany.mock.calls[0][0].data;
      expect(mediaRows).toEqual([
        expect.objectContaining({
          kind: 'IMAGE',
          status: 'READY',
          url: 'url1',
        }),
        expect.objectContaining({
          kind: 'IMAGE',
          status: 'READY',
          url: 'url2',
        }),
      ]);
      expect(postMediaRows).toEqual([
        expect.objectContaining({
          postId: 'post-1',
          url: 'url1',
          type: 'image',
          order: 0,
        }),
        expect.objectContaining({
          postId: 'post-1',
          url: 'url2',
          type: 'image',
          order: 1,
        }),
      ]);
      expect(postMediaRows.map((r: { mediaId: string }) => r.mediaId)).toEqual(
        mediaRows.map((r: { id: string }) => r.id),
      );
      expect(new Set(mediaRows.map((r: { id: string }) => r.id)).size).toBe(2);
    });
  });

  describe('getByTag', () => {
    it('retrieves posts by hashtag with cursor pagination and injects isLiked', async () => {
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        {
          id: 'post-tag-1',
          caption: '#nature',
          likes: [{ profileId: 'viewer-1' }],
        },
        {
          id: 'post-tag-2',
          caption: '#nature',
          likes: [],
        },
      ]);
      mockPrismaService.post.count.mockResolvedValueOnce(2);

      const result = await service.getByTag(
        'nature',
        { page: 2, limit: 5, cursor: 'post-cursor' },
        'viewer-1',
      );

      expect(result.data).toHaveLength(2);
      expect(result.data[0].isLiked).toBe(true);
      expect(result.data[1].isLiked).toBe(false);
      expect(result.data[0]).not.toHaveProperty('likes');
      // Only the viewer's own like is read, to mark the posts they liked.
      expect(mockPrismaService.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          skip: 1,
          take: 5,
          cursor: { id: 'post-cursor' },
          include: expect.objectContaining({
            likes: { where: { profileId: 'viewer-1' }, take: 1 },
          }),
        }),
      );
    });

    it('retrieves posts by hashtag with page-based offset without cursor', async () => {
      mockPrismaService.post.findMany.mockResolvedValueOnce([]);
      mockPrismaService.post.count.mockResolvedValueOnce(0);

      const result = await service.getByTag(
        'travel',
        { page: 1, limit: 10 },
        'viewer-1',
      );

      expect(result.data).toHaveLength(0);
      expect(mockPrismaService.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          skip: 0,
          take: 10,
        }),
      );
    });

    it('lists nothing on the page of a hashtag hidden by staff, and counts nothing', async () => {
      mockPrismaService.post.findMany.mockResolvedValueOnce([]);
      mockPrismaService.post.count.mockResolvedValueOnce(0);

      await service.getByTag('Spam', { page: 1, limit: 10 }, 'viewer-1');

      const visible = { hashtag: { tag: 'spam', isHidden: false } };
      expect(
        mockPrismaService.post.findMany.mock.calls.at(-1)?.[0].where.hashtags
          .some,
      ).toEqual(visible);
      expect(
        mockPrismaService.post.count.mock.calls.at(-1)?.[0].where.hashtags.some,
      ).toEqual(visible);
    });
  });

  describe('findAll', () => {
    it('should return paginated posts with trending sort and currentProfileId', async () => {
      mockPrismaService.post.findMany.mockResolvedValue([
        {
          id: '1',
          type: 'POST',
          profile: { profile: {} },
          media: [],
          likes: [{ profileId: 'current-user' }],
        },
      ]);
      mockPrismaService.post.count.mockResolvedValue(1);

      const result = await service.findAll(
        { page: 2, limit: 10, cursor: 'c-1' },
        'trending',
        'current-user',
      );
      expect(result.data).toHaveLength(1);
      expect(result.meta.total).toBe(1);
      expect(mockPrismaService.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { likes: { _count: 'desc' } },
          cursor: { id: 'c-1' },
          skip: 1,
        }),
      );
    });

    it('leaves what the viewer set aside out of Explore and Frames, and in a hashtag', async () => {
      const read = async (list: () => Promise<unknown>) => {
        mockPrismaService.post.findMany.mockResolvedValueOnce([]);
        mockPrismaService.post.count.mockResolvedValueOnce(0);
        await list();
        return [mockPrismaService.post.findMany, mockPrismaService.post.count]
          .map((query) => query.mock.calls.at(-1)?.[0].where)
          .map((where) => where.OR[0]);
      };
      const page = { page: 1, limit: 10 };
      const setAside = {
        AND: [
          {
            OR: [
              { profileId: 'viewer-1' },
              expect.objectContaining({
                hiddenByUsers: { none: { profileId: 'viewer-1' } },
              }),
            ],
          },
        ],
      };

      for (const list of [
        () => service.findAll(page, 'trending', 'viewer-1'),
        () => service.findAll(page, 'latest', 'viewer-1'),
        () => service.getFramesFeed(page, 'viewer-1'),
      ]) {
        const [listed, counted] = await read(list);
        expect(listed).toMatchObject(setAside);
        expect(counted).toMatchObject(setAside);
      }
      const [byTag] = await read(() =>
        service.getByTag('sea', page, 'viewer-1'),
      );
      expect(byTag).not.toHaveProperty('AND');
    });

    it('lists of others only what is published, here and on a Profile', async () => {
      mockPrismaService.post.findMany.mockResolvedValueOnce([]);
      mockPrismaService.post.count.mockResolvedValueOnce(0);
      await service.findAll({ page: 1, limit: 10 }, 'latest', 'viewer-1');
      const [others] =
        mockPrismaService.post.findMany.mock.calls.at(-1)?.[0].where.OR ?? [];
      expect(others).toMatchObject({ scheduledStatus: 'PUBLISHED' });

      const onProfile = (viewer: string) =>
        (
          service as unknown as {
            getUserProfileVisibilityFilter(
              author: string,
              viewer: string,
              content: object,
            ): Promise<object>;
          }
        ).getUserProfileVisibilityFilter('author-1', viewer, {
          allowMature: false,
          blurSensitiveContent: true,
        });
      const visited = (await onProfile('viewer-1')) as any;
      expect(visited).toMatchObject({ scheduledStatus: 'PUBLISHED' });
      // A post it co-authors follows its author's audience, not its own.
      const own = (await onProfile('author-1')) as any;
      expect(own).not.toHaveProperty('scheduledStatus');
      for (const [where, viewer] of [
        [visited, 'viewer-1'],
        [own, 'author-1'],
      ]) {
        expect(where.OR[0]).toEqual({ profileId: viewer });
        expect(where.OR[1]).toMatchObject({ scheduledStatus: 'PUBLISHED' });
      }
    });

    it('sorts by latest when no sort is given', async () => {
      mockPrismaService.post.findMany.mockResolvedValue([]);
      mockPrismaService.post.count.mockResolvedValue(0);

      const result = await service.findAll(
        { page: 1, limit: 10 },
        undefined,
        'viewer-1',
      );
      expect(result.data).toHaveLength(0);
      expect(result.meta.nextCursor).toBeUndefined();
      expect(mockPrismaService.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: { createdAt: 'desc' },
          skip: 0,
        }),
      );
    });
  });

  describe('a like count the author hid', () => {
    const hidden = (id: string, type: 'POST' | 'FRAME') => ({
      id,
      type,
      profileId: 'author-1',
      hideLikes: true,
      media: [],
      likes: [],
      _count: { likes: 7, comments: 2 },
    });

    it('is left out of the feed and the Frames for everyone but the author', async () => {
      for (const [viewer, likes] of [
        ['viewer-1', null],
        ['author-1', 7],
      ] as const) {
        mockPrismaService.post.findMany.mockResolvedValueOnce([
          hidden('p1', 'POST'),
        ]);
        mockPrismaService.post.count.mockResolvedValueOnce(1);
        const feed = await service.findAll(
          { page: 1, limit: 10 },
          'latest',
          viewer,
        );
        expect((feed.data[0] as any)._count).toEqual({ likes, comments: 2 });

        mockPrismaService.post.findMany.mockResolvedValueOnce([
          hidden('f1', 'FRAME'),
        ]);
        mockPrismaService.post.count.mockResolvedValueOnce(1);
        const frames = await service.getFramesFeed(
          { page: 1, limit: 10 },
          viewer,
        );
        expect((frames.data[0] as any)._count).toEqual({ likes, comments: 2 });
      }
    });
  });

  describe('getFramesFeed', () => {
    it('brings the ads among Frames as any other Frame, and whether their authors are followed', async () => {
      const frame = (id: string, profileId: string) => ({
        id,
        type: 'FRAME',
        profileId,
        profile: { id: profileId, privacyLevel: Visibility.PUBLIC },
        media: [],
        likes: [{ profileId: 'viewer-1' }],
      });
      mockPrismaService.post.findMany
        .mockResolvedValueOnce([frame('frame-1', 'author')])
        .mockResolvedValueOnce([frame('ad-frame', 'shop')]);
      mockPrismaService.post.count.mockResolvedValueOnce(1);
      mockPrismaService.follow.findMany.mockResolvedValueOnce([
        { followingId: 'shop', status: 'ACCEPTED' },
      ]);
      const where = { id: { in: ['ad-frame'] } };
      mockPaidPosts.among.mockImplementationOnce(
        async (frames, _viewer, _place, load) => [
          ...frames,
          ...(await load(where, {
            allowMature: false,
            blurSensitiveContent: true,
          })),
        ],
      );

      const { data, meta } = await service.getFramesFeed(
        { page: 1, limit: 10 },
        'viewer-1',
      );

      // The recordings of lives are not among the Frames to discover.
      for (const { where } of [
        mockPrismaService.post.findMany.mock.calls.at(-2)?.[0] ?? {},
        mockPrismaService.post.count.mock.calls.at(-1)?.[0] ?? {},
      ]) {
        expect(where).toMatchObject({
          type: 'FRAME',
          fromLive: { is: null },
        });
      }
      expect(mockPaidPosts.among).toHaveBeenCalledWith(
        expect.any(Array),
        'viewer-1',
        'FRAMES',
        expect.any(Function),
      );
      expect(mockPrismaService.post.findMany.mock.calls.at(-1)?.[0].where).toBe(
        where,
      );
      expect(data).toMatchObject([
        { id: 'frame-1', followStatus: 'NONE' },
        { id: 'ad-frame', isLiked: true, followStatus: 'ACCEPTED' },
      ]);
      // An ad is no Frame of the count: the pages stay as they are.
      expect(meta.total).toBe(1);
    });

    it('brings each Frame’s template and credit, as the viewer may see them', async () => {
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        {
          id: 'frame-1',
          type: 'FRAME',
          profileId: 'author',
          media: [],
          likes: [],
          studioTemplate: { id: 'tpl-1', uses: 7, isPublic: true },
          madeWithTemplate: null,
        },
      ]);
      mockPrismaService.post.count.mockResolvedValueOnce(1);
      const result = await service.getFramesFeed(
        { page: 1, limit: 5 },
        'viewer-1',
      );
      expect(
        mockPrismaService.post.findMany.mock.calls.at(-1)?.[0].include,
      ).toMatchObject({
        studioTemplate: expect.any(Object),
        madeWithTemplate: expect.any(Object),
      });
      expect(result.data[0]).toMatchObject({
        studioTemplate: { id: 'tpl-1', uses: 7 },
        madeWithTemplate: null,
      });
    });

    it('returns frames feed with currentProfileId and cursor', async () => {
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        {
          id: 'frame-1',
          type: 'FRAME',
          media: [],
          likes: [{ profileId: 'viewer-1' }],
        },
      ]);
      mockPrismaService.post.count.mockResolvedValueOnce(1);

      const result = await service.getFramesFeed(
        { page: 1, limit: 5, cursor: 'prev-id' },
        'viewer-1',
      );

      expect(result.data).toHaveLength(1);
      expect(mockPrismaService.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ type: 'FRAME' }),
          cursor: { id: 'prev-id' },
          skip: 1,
        }),
      );
    });
  });

  describe('the viewer’s Follow towards the author', () => {
    const frame = (id: string, profileId: string) => ({
      id,
      type: 'FRAME',
      profileId,
      visibility: Visibility.PUBLIC,
      profile: {
        id: profileId,
        username: profileId,
        privacyLevel: Visibility.PUBLIC,
      },
      media: [],
      likes: [],
    });
    const framesFor = async (viewer: string, authors: string[]) => {
      mockPrismaService.post.findMany.mockResolvedValueOnce(
        authors.map((author, i) => frame(`f-${i}`, author)),
      );
      mockPrismaService.post.count.mockResolvedValueOnce(authors.length);
      const page = await service.getFramesFeed({ page: 1, limit: 10 }, viewer);
      return page.data as unknown as Record<string, unknown>[];
    };

    it('says none, asked for or accepted on each Frame, in one query for the page', async () => {
      mockPrismaService.follow.findMany.mockResolvedValueOnce([
        { followingId: 'followed', status: 'ACCEPTED' },
        { followingId: 'asked', status: 'PENDING' },
      ]);

      const frames = await framesFor('viewer-1', [
        'followed',
        'asked',
        'stranger',
        'followed',
        'viewer-1',
      ]);

      expect(frames.map((f) => f.followStatus)).toEqual([
        'ACCEPTED',
        'PENDING',
        'NONE',
        'ACCEPTED',
        undefined,
      ]);
      // One's own Frame does not carry it at all.
      expect(frames[4]).not.toHaveProperty('followStatus');
      // Only the viewer's own Follows are read, and nothing else of them.
      expect(mockPrismaService.follow.findMany).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.follow.findMany).toHaveBeenCalledWith({
        where: {
          followerId: 'viewer-1',
          followingId: { in: ['followed', 'asked', 'stranger'] },
        },
        select: { followingId: true, status: true },
      });
      expect(mockPrismaService.follow.findUnique).not.toHaveBeenCalled();
    });

    it('is read again for each viewer: one never sees another’s', async () => {
      mockPrismaService.follow.findMany.mockImplementation(
        async ({ where }: { where: { followerId: string } }) =>
          where.followerId === 'viewer-1'
            ? [{ followingId: 'author-1', status: 'ACCEPTED' }]
            : [],
      );

      const [first] = await framesFor('viewer-1', ['author-1']);
      const [second] = await framesFor('viewer-2', ['author-1']);

      expect(first.followStatus).toBe('ACCEPTED');
      expect(second.followStatus).toBe('NONE');
      mockPrismaService.follow.findMany.mockResolvedValue([]);
    });

    it('reads no Follow for a page of one’s own Frames', async () => {
      const [own] = await framesFor('viewer-1', ['viewer-1']);

      expect(own).not.toHaveProperty('followStatus');
      expect(mockPrismaService.follow.findMany).not.toHaveBeenCalled();
    });

    it('is left out when no one is signed in', async () => {
      const [shown] = await framesFor(undefined as unknown as string, [
        'author-1',
      ]);

      expect(shown).not.toHaveProperty('followStatus');
      expect(mockPrismaService.follow.findMany).not.toHaveBeenCalled();
    });

    it.each([
      ['NONE', []],
      ['PENDING', [{ followingId: 'author-1', status: 'PENDING' }]],
      ['ACCEPTED', [{ followingId: 'author-1', status: 'ACCEPTED' }]],
    ])('says %s on a post read alone', async (status, follows) => {
      mockPrismaService.post.findUnique.mockResolvedValueOnce(
        frame('p-1', 'author-1'),
      );
      mockPrismaService.follow.findMany.mockResolvedValueOnce(follows);

      const post = await service.findOne('p-1', 'viewer-1');

      expect(post.followStatus).toBe(status);
    });

    it('is left out on one’s own post read alone', async () => {
      mockPrismaService.post.findUnique.mockResolvedValueOnce(
        frame('p-1', 'author-1'),
      );

      const post = await service.findOne('p-1', 'author-1');

      expect(post).not.toHaveProperty('followStatus');
      expect(mockPrismaService.follow.findMany).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('throws NotFoundException if post is not found', async () => {
      mockPrismaService.post.findUnique.mockResolvedValueOnce(null);
      await expect(service.findOne('missing-id', 'viewer-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('answers the post with its media addresses resolved', async () => {
      mockPrismaService.post.findUnique.mockResolvedValueOnce({
        id: 'p-1',
        profileId: 'author-1',
        visibility: Visibility.PUBLIC,
        profile: { id: 'author-1', privacyLevel: Visibility.PUBLIC, user: {} },
        likes: [],
        // As a post is created: the row points at its Media, whose own
        // addresses are the ones shown.
        media: [
          {
            url: '/uploads/old.jpg',
            media: { url: '/uploads/a.jpg', standardUrl: '/uploads/a.webp' },
          },
        ],
      });
      const shown = (await service.findOne('p-1', 'viewer-1')) as {
        media: unknown[];
        isLocked?: boolean;
      };

      expect(shown.media[0]).toMatchObject({
        url: '/uploads/a.jpg',
        standardUrl: '/uploads/a.webp',
      });
      expect(shown).not.toHaveProperty('isLocked');
    });

    it('allows author to view post even if profile is private', async () => {
      mockPrismaService.post.findUnique.mockResolvedValueOnce({
        id: 'p-1',
        profileId: 'author-1',
        visibility: Visibility.PUBLIC,
        profile: {
          id: 'author-1',
          privacyLevel: Visibility.PRIVATE,
          user: {},
        },
        likes: [],
      });

      const post = await service.findOne('p-1', 'author-1');
      expect(post).toBeDefined();
      expect(mockAnalyticsService.trackPostView).toHaveBeenCalledWith(
        'p-1',
        'author-1',
      );
    });

    it('throws ForbiddenException if profile is private and viewer is not following', async () => {
      mockPrismaService.post.findUnique.mockResolvedValueOnce({
        id: 'p-1',
        profileId: 'author-1',
        visibility: Visibility.PUBLIC,
        profile: {
          id: 'author-1',
          privacyLevel: Visibility.PRIVATE,
          user: {},
        },
        likes: [],
      });
      mockPrismaService.follow.findUnique.mockResolvedValueOnce(null);

      await expect(service.findOne('p-1', 'other-user')).rejects.toThrow(
        'This account is private',
      );
    });

    it('allows viewer to view private profile post if follow is ACCEPTED', async () => {
      mockPrismaService.post.findUnique.mockResolvedValueOnce({
        id: 'p-1',
        profileId: 'author-1',
        visibility: Visibility.PUBLIC,
        profile: {
          id: 'author-1',
          privacyLevel: Visibility.PRIVATE,
          user: {},
        },
        likes: [],
      });
      mockPrismaService.follow.findUnique.mockResolvedValueOnce({
        status: 'ACCEPTED',
      });

      const post = await service.findOne('p-1', 'follower-1');
      expect(post).toBeDefined();
    });

    it('throws ForbiddenException if post visibility is PRIVATE and viewer is not author', async () => {
      mockPrismaService.post.findUnique.mockResolvedValueOnce({
        id: 'p-1',
        profileId: 'author-1',
        visibility: Visibility.PRIVATE,
        profile: {
          id: 'author-1',
          privacyLevel: Visibility.PUBLIC,
          user: {},
        },
        likes: [],
      });

      await expect(service.findOne('p-1', 'other-user')).rejects.toThrow(
        'This post is private',
      );
    });

    it('checks follower status when post visibility is FOLLOWERS', async () => {
      mockPrismaService.post.findUnique.mockResolvedValueOnce({
        id: 'p-1',
        profileId: 'author-1',
        visibility: Visibility.FOLLOWERS,
        profile: {
          id: 'author-1',
          privacyLevel: Visibility.PUBLIC,
          user: {},
        },
        likes: [],
      });
      mockPrismaService.follow.findUnique.mockResolvedValueOnce(null);
      await expect(service.findOne('p-1', 'viewer-1')).rejects.toThrow(
        'This post is for followers only',
      );

      mockPrismaService.post.findUnique.mockResolvedValueOnce({
        id: 'p-1',
        profileId: 'author-1',
        visibility: Visibility.FOLLOWERS,
        profile: {
          id: 'author-1',
          privacyLevel: Visibility.PUBLIC,
          user: {},
        },
        likes: [],
      });
      mockPrismaService.follow.findUnique.mockResolvedValueOnce({
        status: 'PENDING',
      });
      await expect(service.findOne('p-1', 'viewer-1')).rejects.toThrow(
        'This post is for followers only',
      );

      mockPrismaService.post.findUnique.mockResolvedValueOnce({
        id: 'p-1',
        profileId: 'author-1',
        visibility: Visibility.FOLLOWERS,
        profile: {
          id: 'author-1',
          privacyLevel: Visibility.PUBLIC,
          user: {},
        },
        likes: [{ profileId: 'viewer-1' }],
      });
      mockPrismaService.follow.findUnique.mockResolvedValueOnce({
        status: 'ACCEPTED',
      });
      const result = await service.findOne('p-1', 'viewer-1');
      expect(result.isLiked).toBe(true);
    });

    it('sanitizes _count.likes to null when hideLikes is true for a non-author viewer', async () => {
      mockPrismaService.post.findUnique.mockResolvedValueOnce({
        id: 'p-1',
        profileId: 'author-1',
        visibility: Visibility.PUBLIC,
        hideLikes: true,
        profile: {
          id: 'author-1',
          privacyLevel: Visibility.PUBLIC,
          user: {},
        },
        _count: { likes: 42, comments: 5 },
        likes: [],
      });
      const result = (await service.findOne('p-1', 'viewer-1')) as any;
      expect(result._count.likes).toBeNull();
      expect(result._count.comments).toBe(5);
    });

    it('preserves _count.likes when hideLikes is true for the author viewer', async () => {
      mockPrismaService.post.findUnique.mockResolvedValueOnce({
        id: 'p-1',
        profileId: 'author-1',
        visibility: Visibility.PUBLIC,
        hideLikes: true,
        profile: {
          id: 'author-1',
          privacyLevel: Visibility.PUBLIC,
          user: {},
        },
        _count: { likes: 42, comments: 5 },
        likes: [],
      });
      const result = (await service.findOne('p-1', 'author-1')) as any;
      expect(result._count.likes).toBe(42);
    });

    it('catches and logs error if analytics trackPostView fails', async () => {
      const consoleErrorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => {});
      mockPrismaService.post.findUnique.mockResolvedValueOnce({
        id: 'p-analytics',
        profileId: 'author-1',
        visibility: Visibility.PUBLIC,
        profile: {
          id: 'author-1',
          privacyLevel: Visibility.PUBLIC,
          user: {},
        },
        likes: [],
      });
      mockAnalyticsService.trackPostView.mockRejectedValueOnce(
        new Error('Redis down'),
      );

      const post = await service.findOne('p-analytics', 'author-1');
      expect(post).toBeDefined();
      await new Promise((resolve) => setImmediate(resolve));
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Failed to track view in findOne:',
        expect.any(Error),
      );
      consoleErrorSpy.mockRestore();
    });
  });

  describe('pinning to the profile', () => {
    const shown = {
      id: 'post-1',
      profileId: 'author-1',
      pinnedToProfileAt: null,
      deletedAt: null,
      archivedAt: null,
      moderationStatus: 'VISIBLE',
    };
    let tx: any;

    beforeEach(() => {
      tx = {
        post: {
          findUnique: vi.fn().mockResolvedValue(shown),
          count: vi.fn().mockResolvedValue(0),
          update: vi.fn(async ({ data }) => ({ id: 'post-1', ...data })),
        },
        postCollaborator: { count: vi.fn().mockResolvedValue(0) },
        user: { findMany: vi.fn().mockResolvedValue([]) },
        $queryRaw: vi.fn().mockResolvedValue([]),
      };
      (mockPrismaService as any).$transaction = vi.fn((cb: any) => cb(tx));
    });

    it('pins a post under the Profile lock, counting only the posts it shows', async () => {
      tx.post.count.mockResolvedValue(PROFILE_PINS_MAX - 1);

      const result = await editing.pinToProfile('post-1');

      expect(result.pinnedToProfileAt).toBeInstanceOf(Date);
      expect(tx.$queryRaw).toHaveBeenCalled();
      expect(tx.post.count).toHaveBeenCalledWith({
        where: expect.objectContaining({
          profileId: 'author-1',
          pinnedToProfileAt: { not: null },
          deletedAt: null,
          archivedAt: null,
        }),
      });
    });

    it('counts the pins it made as collaborator toward the most it can pin', async () => {
      tx.post.count.mockResolvedValue(PROFILE_PINS_MAX - 1);
      tx.postCollaborator.count.mockResolvedValue(1);

      await expect(editing.pinToProfile('post-1')).rejects.toMatchObject({
        response: { errorCode: 'PROFILE_PINS_FULL' },
      });
      expect(tx.postCollaborator.count).toHaveBeenCalledWith({
        where: expect.objectContaining({
          profileId: 'author-1',
          status: 'ACCEPTED',
          pinnedAt: { not: null },
          // One its author closed to it is not on its profile.
          post: {
            AND: [
              expect.objectContaining({ archivedAt: null }),
              { OR: [{ profileId: 'author-1' }, expect.any(Object)] },
            ],
          },
        }),
      });
      expect(tx.post.update).not.toHaveBeenCalled();
    });

    it('refuses a pin past the most a Profile can pin', async () => {
      tx.post.count.mockResolvedValue(PROFILE_PINS_MAX);

      await expect(editing.pinToProfile('post-1')).rejects.toMatchObject({
        response: { errorCode: 'PROFILE_PINS_FULL' },
      });
      expect(tx.post.update).not.toHaveBeenCalled();
    });

    it('changes nothing for a post already pinned, and pins none deleted or archived', async () => {
      const at = new Date('2026-11-01T00:00:00Z');
      tx.post.findUnique.mockResolvedValueOnce({
        ...shown,
        pinnedToProfileAt: at,
      });
      await expect(editing.pinToProfile('post-1')).resolves.toEqual({
        id: 'post-1',
        pinnedToProfileAt: at,
      });

      for (const gone of [
        { ...shown, deletedAt: at },
        { ...shown, archivedAt: at },
        null,
      ]) {
        tx.post.findUnique.mockResolvedValueOnce(gone);
        await expect(editing.pinToProfile('post-1')).rejects.toMatchObject({
          response: { errorCode: 'POST_NOT_FOUND' },
        });
      }
      expect(tx.post.update).not.toHaveBeenCalled();
    });

    it('unpins a post', async () => {
      mockPrismaService.post.update.mockResolvedValueOnce({
        id: 'post-1',
        pinnedToProfileAt: null,
      });
      await expect(editing.unpinFromProfile('post-1')).resolves.toEqual({
        id: 'post-1',
        pinnedToProfileAt: null,
      });
      expect(mockPrismaService.post.update).toHaveBeenCalledWith({
        where: { id: 'post-1' },
        data: { pinnedToProfileAt: null },
        select: { id: true, pinnedToProfileAt: true },
      });
    });

    it('lists its own pins first, the latest pin first, then the rest newest first', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        id: 'user-1',
        username: 'user',
        privacyLevel: Visibility.PUBLIC,
      });
      mockPrismaService.post.findMany
        .mockResolvedValueOnce([{ id: 'pin-b' }, { id: 'pin-a' }])
        .mockResolvedValueOnce([{ id: 'new' }, { id: 'old' }]);
      mockPrismaService.post.count.mockResolvedValueOnce(4);

      const result = await service.findByUser(
        'user',
        { page: 1, limit: 10 },
        undefined,
        'viewer-1',
      );

      const [pinsQuery, restQuery] = mockPrismaService.post.findMany.mock.calls
        .slice(-2)
        .map((call) => call[0]);
      // Its own pins (no pin as collaborator here).
      expect(pinsQuery.where.AND[0]).toEqual({
        OR: [{ profileId: 'user-1', pinnedToProfileAt: { not: null } }],
      });
      expect(pinsQuery.orderBy).toEqual([
        { pinnedToProfileAt: 'desc' },
        { id: 'desc' },
      ]);
      expect(restQuery.where.AND[1]).toEqual({
        id: { notIn: ['pin-b', 'pin-a'] },
      });
      expect(restQuery.orderBy).toEqual([
        { createdAt: 'desc' },
        { id: 'desc' },
      ]);
      expect(restQuery.take).toBe(8);
      expect(result.data.map((post: { id: string }) => post.id)).toEqual([
        'pin-b',
        'pin-a',
        'new',
        'old',
      ]);
    });

    it("mixes in its pins as collaborator by when they were made, and marks only this profile's pins", async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        id: 'user-1',
        username: 'user',
        privacyLevel: Visibility.PUBLIC,
      });
      mockPrismaService.postCollaborator.findMany.mockResolvedValueOnce([
        { postId: 'co-pinned', pinnedAt: new Date('2026-11-05T00:00:00Z') },
      ]);
      mockPrismaService.post.findMany
        .mockResolvedValueOnce([
          {
            id: 'own-pin',
            profileId: 'user-1',
            pinnedToProfileAt: new Date('2026-11-01T00:00:00Z'),
          },
          {
            id: 'co-pinned',
            profileId: 'author-2',
            // The author's own pin, on the author's profile.
            pinnedToProfileAt: new Date('2026-10-01T00:00:00Z'),
          },
        ])
        .mockResolvedValueOnce([
          {
            id: 'co-not-pinned',
            profileId: 'author-3',
            pinnedToProfileAt: new Date('2026-10-02T00:00:00Z'),
          },
        ]);
      mockPrismaService.post.count.mockResolvedValueOnce(3);

      const result = await service.findByUser(
        'user',
        { page: 1, limit: 10 },
        undefined,
        'viewer-1',
      );

      expect(mockPrismaService.postCollaborator.findMany).toHaveBeenCalledWith({
        where: {
          profileId: 'user-1',
          status: 'ACCEPTED',
          pinnedAt: { not: null },
        },
        select: { postId: true, pinnedAt: true },
      });
      const [pinsQuery] = mockPrismaService.post.findMany.mock.calls
        .slice(-2)
        .map((call) => call[0]);
      expect(pinsQuery.where.AND[0].OR[1]).toEqual({
        id: { in: ['co-pinned'] },
        collaborator: { profileId: 'user-1', status: 'ACCEPTED' },
      });
      // The newer pin as collaborator comes first.
      expect(
        result.data.map(
          (post: { id: string; pinnedToProfileAt: Date | null }) => [
            post.id,
            post.pinnedToProfileAt?.toISOString() ?? null,
          ],
        ),
      ).toEqual([
        ['co-pinned', '2026-11-05T00:00:00.000Z'],
        ['own-pin', '2026-11-01T00:00:00.000Z'],
        // Pinned by its author on the author's profile, not here.
        ['co-not-pinned', null],
      ]);
    });

    it('leaves a pin beyond those shown first among the rest', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        id: 'user-1',
        username: 'user',
        privacyLevel: Visibility.PUBLIC,
      });
      const pins = Array.from({ length: PROFILE_PINS_MAX + 1 }, (_, i) => ({
        id: `pin-${i}`,
        profileId: 'user-1',
        pinnedToProfileAt: new Date(Date.UTC(2026, 10, 20 - i)),
      }));
      mockPrismaService.post.findMany
        .mockResolvedValueOnce(pins)
        .mockResolvedValueOnce([]);
      mockPrismaService.post.count.mockResolvedValueOnce(pins.length);

      await service.findByUser(
        'user',
        { page: 1, limit: 10 },
        undefined,
        'viewer-1',
      );

      const restQuery = mockPrismaService.post.findMany.mock.lastCall?.[0];
      expect(restQuery.where.AND[1]).toEqual({
        id: { notIn: pins.slice(0, PROFILE_PINS_MAX).map(({ id }) => id) },
      });
    });

    it('starts a later page after the pins', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        id: 'user-1',
        username: 'user',
        privacyLevel: Visibility.PUBLIC,
      });
      mockPrismaService.post.findMany
        .mockResolvedValueOnce([{ id: 'pin-a' }, { id: 'pin-b' }])
        .mockResolvedValueOnce([]);
      mockPrismaService.post.count.mockResolvedValueOnce(30);

      await service.findByUser(
        'user',
        { page: 2, limit: 10 },
        undefined,
        'viewer-1',
      );

      const restQuery = mockPrismaService.post.findMany.mock.calls.at(-1)?.[0];
      // Page 2 starts at the 11th: the 2 pins and 8 others came before.
      expect(restQuery.skip).toBe(8);
      expect(restQuery.take).toBe(10);
    });

    it('goes on from the cursor, inside the pins or after them', async () => {
      const pins = [{ id: 'pin-a' }, { id: 'pin-b' }];
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'user-1',
        username: 'user',
        privacyLevel: Visibility.PUBLIC,
      });
      mockPrismaService.post.count.mockResolvedValue(5);

      mockPrismaService.post.findMany
        .mockResolvedValueOnce(pins)
        .mockResolvedValueOnce([{ id: 'p1' }]);
      const inside = await service.findByUser(
        'user',
        { limit: 2, cursor: 'pin-a' },
        undefined,
        'viewer-1',
      );
      expect(inside.data.map((post: { id: string }) => post.id)).toEqual([
        'pin-b',
        'p1',
      ]);
      const afterFirstPin =
        mockPrismaService.post.findMany.mock.calls.at(-1)?.[0];
      expect(afterFirstPin.skip).toBe(0);
      expect(afterFirstPin.cursor).toBeUndefined();

      mockPrismaService.post.findMany
        .mockResolvedValueOnce(pins)
        .mockResolvedValueOnce([{ id: 'p2' }]);
      await service.findByUser(
        'user',
        { limit: 2, cursor: 'p1' },
        undefined,
        'viewer-1',
      );
      const afterPins = mockPrismaService.post.findMany.mock.calls.at(-1)?.[0];
      expect(afterPins.cursor).toEqual({ id: 'p1' });
      expect(afterPins.skip).toBe(1);
      expect(afterPins.take).toBe(2);
      mockPrismaService.profile.findFirst.mockReset();
      mockPrismaService.post.count.mockReset();
    });

    it('lists the posts it accepted to author too, with their co-author', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        id: 'user-1',
        username: 'user',
        privacyLevel: Visibility.PUBLIC,
      });
      mockPrismaService.post.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: 'collab',
            profileId: 'author',
            collaborator: { status: 'ACCEPTED', profile: { id: 'user-1' } },
          },
        ]);
      mockPrismaService.post.count.mockResolvedValueOnce(1);

      const result = await service.findByUser(
        'user',
        { page: 1, limit: 10 },
        undefined,
        'viewer-1',
      );

      const restQuery = mockPrismaService.post.findMany.mock.calls.at(-1)?.[0];
      expect(restQuery.where.AND[0].AND[0]).toEqual({
        OR: [
          { profileId: 'user-1' },
          { collaborator: { profileId: 'user-1', status: 'ACCEPTED' } },
        ],
      });
      expect(result.data[0].collaborator).toEqual({
        id: 'user-1',
        pinnedAt: null,
      });
    });
  });

  describe('findByUser', () => {
    it('throws NotFoundException when user is not found', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);
      await expect(
        service.findByUser('unknown', { page: 1, limit: 10 }, undefined, 'v'),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws ForbiddenException when target profile is private and viewer is not following', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        id: 'priv-user',
        username: 'priv',
        privacyLevel: Visibility.PRIVATE,
        user: {},
      });
      mockPrismaService.follow.findUnique.mockResolvedValueOnce({
        status: 'PENDING',
      });
      await expect(
        service.findByUser('priv', { page: 1, limit: 10 }, undefined, 'viewer'),
      ).rejects.toThrow('This account is private');
    });

    it('allows author or accepted follower to view posts with optional type filter', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        id: 'user-1',
        username: 'username',
        privacyLevel: Visibility.PUBLIC,
        user: {},
      });
      mockPrismaService.post.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { id: 'post-1', profileId: 'user-1', likes: [{ id: 'l1' }] },
        ]);
      mockPrismaService.post.count.mockResolvedValueOnce(1);

      const result = await service.findByUser(
        'username',
        { page: 2, limit: 10, cursor: 'c-user' },
        'FRAME',
        'user-1',
      );
      expect(result.data).toHaveLength(1);
      const query = mockPrismaService.post.findMany.mock.calls.at(-1)?.[0];
      const [own, visibility, type] = query.where.AND[0].AND;
      expect(own.OR[0]).toEqual({ profileId: 'user-1' });
      expect(type).toEqual({ type: 'FRAME' });
      // Their own grid leaves out what moderation removed.
      expect(visibility).toEqual(
        expect.objectContaining({ moderationStatus: { not: 'REMOVED' } }),
      );
      expect(query.skip).toBe(1);
      expect(query.cursor).toEqual({ id: 'c-user' });
    });

    it('constructs follower filter when viewer is logged in and not author', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        id: 'user-author',
        username: 'username',
        privacyLevel: Visibility.PUBLIC,
        user: {},
      });
      mockPrismaService.post.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      mockPrismaService.post.count.mockResolvedValueOnce(0);

      const result = await service.findByUser(
        'username',
        { page: 1, limit: 10 },
        undefined,
        'viewer-2',
      );
      expect(result.data).toHaveLength(0);
      const query = mockPrismaService.post.findMany.mock.calls.at(-1)?.[0];
      const [own, visibility] = query.where.AND[0].AND;
      expect(own.OR[0]).toEqual({ profileId: 'user-author' });
      expect(visibility).toEqual(
        expect.objectContaining({
          moderationStatus: { in: ['VISIBLE', 'FLAGGED'] },
        }),
      );
    });

    it('shows a viewer no hidden, removed or mature posts on a Profile page by default', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        id: 'user-public',
        username: 'username',
        privacyLevel: Visibility.PUBLIC,
        user: {},
      });
      mockPrismaService.post.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      mockPrismaService.post.count.mockResolvedValueOnce(0);

      await service.findByUser(
        'username',
        { page: 1, limit: 10 },
        undefined,
        'viewer-2',
      );

      const query = mockPrismaService.post.findMany.mock.calls.at(-1)?.[0];
      expect(query.where.AND[0].AND[1]).toEqual(
        expect.objectContaining({
          moderationStatus: { in: ['VISIBLE', 'FLAGGED'] },
          deletedAt: null,
          archivedAt: null,
          contentRating: 'GENERAL',
        }),
      );
    });

    it('shows mature posts on a Profile page to a viewer who allows them, blurred if asked', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        id: 'user-author',
        username: 'username',
        privacyLevel: Visibility.PUBLIC,
        user: {},
      });
      mockPrismaService.profile.findUnique.mockResolvedValueOnce({
        userId: 'viewer-user',
      });
      mockPrismaService.userSettings.findUnique.mockResolvedValueOnce({
        contentPreference: 'MATURE',
        blurSensitiveContent: true,
      });
      mockPrismaService.post.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            id: 'p-m',
            profileId: 'user-author',
            contentRating: 'MATURE',
            likes: [],
            media: [],
          },
        ]);
      mockPrismaService.post.count.mockResolvedValueOnce(1);

      const result = await service.findByUser(
        'username',
        { page: 1, limit: 10 },
        undefined,
        'viewer-2',
      );

      const where =
        mockPrismaService.post.findMany.mock.calls.at(-1)?.[0].where;
      expect(where.AND[0].AND[1].contentRating).toBeUndefined();
      expect((result.data[0] as any).shouldBlurSensitive).toBe(true);
    });
  });

  describe('block and visibility rules', () => {
    const publicPost = {
      id: 'p-1',
      profileId: 'author-1',
      visibility: Visibility.PUBLIC,
      moderationStatus: 'VISIBLE',
      profile: {
        id: 'author-1',
        privacyLevel: Visibility.PUBLIC,
        user: {},
      },
      likes: [],
    };

    it('answers NotFound on post detail across a block', async () => {
      mockPrismaService.post.findUnique.mockResolvedValueOnce(publicPost);
      mockPrismaService.block.findFirst.mockResolvedValueOnce({ id: 'b1' });

      await expect(service.findOne('p-1', 'viewer-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('hides HIDDEN posts from everyone but the author, and REMOVED ones from the author too', async () => {
      for (const moderationStatus of ['HIDDEN', 'REMOVED']) {
        mockPrismaService.post.findUnique.mockResolvedValueOnce({
          ...publicPost,
          moderationStatus,
        });
        await expect(service.findOne('p-1', 'viewer-1')).rejects.toThrow(
          NotFoundException,
        );
      }

      mockPrismaService.post.findUnique.mockResolvedValueOnce({
        ...publicPost,
        moderationStatus: 'HIDDEN',
      });
      await expect(service.findOne('p-1', 'author-1')).resolves.toBeDefined();

      mockPrismaService.post.findUnique.mockResolvedValueOnce({
        ...publicPost,
        moderationStatus: 'REMOVED',
      });
      await expect(service.findOne('p-1', 'author-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('applies the public visibility filter, including blocks, to hashtag pages', async () => {
      mockPrismaService.post.findMany.mockResolvedValueOnce([]);
      mockPrismaService.post.count.mockResolvedValueOnce(0);

      await service.getByTag('summer', { page: 1, limit: 10 }, 'viewer-1');

      const where =
        mockPrismaService.post.findMany.mock.calls.at(-1)?.[0].where;
      expect(where.hashtags).toBeDefined();
      // The viewer's own posts are listed too, but not a removed one nor one
      // they deleted or archived.
      expect(where.OR[1]).toEqual({
        profileId: 'viewer-1',
        moderationStatus: { not: 'REMOVED' },
        deletedAt: null,
        archivedAt: null,
      });
      expect(where.OR[0]).toMatchObject({
        visibility: Visibility.PUBLIC,
        moderationStatus: 'VISIBLE',
        deletedAt: null,
        archivedAt: null,
        profile: {
          AND: [
            { privacyLevel: Visibility.PUBLIC },
            {
              user: { isTestAccount: false },
              blocking: { none: { blockedId: 'viewer-1' } },
              blockedBy: { none: { blockerId: 'viewer-1' } },
            },
          ],
        },
      });
    });

    it('answers NotFound for the tagged tab of a Profile in a block relation', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        id: 'p-x',
        username: 'alice',
      });
      mockPrismaService.block.findFirst.mockResolvedValueOnce({ id: 'b1' });

      await expect(
        service.getTaggedPosts('alice', { page: 1, limit: 10 }, 'viewer-1'),
      ).rejects.toThrow('User not found');
    });
  });

  describe('getTaggedPosts', () => {
    it('throws NotFoundException when profile is not found', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);
      await expect(
        service.getTaggedPosts('unknown', { page: 1, limit: 10 }, 'viewer-1'),
      ).rejects.toThrow('User not found');
    });

    it('returns empty list for tagged posts when no posts match', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        id: 'prof-tagged',
        username: 'alice',
      });
      mockPrismaService.post.findMany.mockResolvedValueOnce([]);
      mockPrismaService.post.count.mockResolvedValueOnce(0);

      const result = await service.getTaggedPosts(
        'alice',
        { page: 1, limit: 10 },
        'viewer-1',
      );

      expect(result.data).toHaveLength(0);
      expect(result.meta.nextCursor).toBeUndefined();
      // A tag still waiting for the Profile's approval is not listed.
      const shownTag = {
        tags: { some: { profileId: 'prof-tagged', status: 'SHOWN' } },
      };
      expect(mockPrismaService.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining(shownTag) }),
      );
      expect(mockPrismaService.post.count).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining(shownTag) }),
      );
    });

    it('returns paginated tagged posts with cursor and injects isLiked', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        id: 'prof-tagged',
        username: 'alice',
      });
      mockPrismaService.post.findMany.mockResolvedValueOnce([
        {
          id: 'post-tag-1',
          tags: [{ profileId: 'prof-tagged' }],
          likes: [{ profileId: 'viewer-1' }],
        },
        {
          id: 'post-tag-2',
          tags: [{ profileId: 'prof-tagged' }],
          likes: [],
        },
      ]);
      mockPrismaService.post.count.mockResolvedValueOnce(2);

      const result = await service.getTaggedPosts(
        'alice',
        { page: 2, limit: 10, cursor: 'c-tag' },
        'viewer-1',
      );

      expect(result.data).toHaveLength(2);
      expect(result.data[0].isLiked).toBe(true);
      expect(result.data[1].isLiked).toBe(false);
      // Only the viewer's own like is read, to mark the posts they liked.
      expect(mockPrismaService.post.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          skip: 1,
          cursor: { id: 'c-tag' },
          include: expect.objectContaining({
            likes: { where: { profileId: 'viewer-1' }, take: 1 },
          }),
        }),
      );
    });
  });

  describe('update', () => {
    beforeEach(() => {
      mockPrismaService.$transaction.mockImplementation(async (work) =>
        work(mockPrismaService),
      );
      mockPrismaService.post.findUnique.mockResolvedValue({ caption: 'old' });
    });

    it.each([
      ['a new caption', { caption: 'new' }, 'new', true],
      ['a new cover', { coverTimeMs: 0 }, 'old', true],
      ['the same caption sent again', { caption: 'old' }, 'old', false],
      ['who may comment', { turnOffComments: true }, 'old', false],
    ])(
      'with %s, the ads that show it are reviewed again or not',
      async (_what, dto, caption, again) => {
        mockPrismaService.post.update.mockResolvedValue({
          id: 'post-1',
          caption,
          media: [],
        });

        await editing.update('post-1', dto);

        expect(mockPrismaService.ad.findMany).toHaveBeenCalledTimes(
          again ? 1 : 0,
        );
        if (again) {
          expect(mockPrismaService.ad.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
              where: expect.objectContaining({ postId: 'post-1' }),
            }),
          );
        }
      },
    );

    it('holds the post before it reads the caption it replaces', async () => {
      mockPrismaService.post.update.mockResolvedValue({
        id: 'post-1',
        caption: 'new',
        media: [],
      });
      await editing.update('post-1', { caption: 'new' });
      const [sql, id] = mockPrismaService.$queryRaw.mock.calls[0];
      expect(sql.join('?')).toMatch(/"posts" WHERE id = \? FOR NO KEY UPDATE$/);
      expect(id).toBe('post-1');
      const [held] = mockPrismaService.$queryRaw.mock.invocationCallOrder;
      const [read] = mockPrismaService.post.findUnique.mock.invocationCallOrder;
      expect(held).toBeLessThan(read);
    });

    it.each([
      ['its cover', () => mockFrameCover.choose],
      ['its check', () => mockPostDistributionService.moderateEditedCaption],
      ['its topic', () => mockPostDistributionService.reembedEditedCaption],
    ])(
      'asks for the rest and fails when %s cannot be asked for',
      async (what, job) => {
        mockPrismaService.post.update.mockResolvedValue({
          id: 'post-1',
          caption: 'new',
          media: [],
        });
        const makeCover = vi.fn().mockResolvedValue(undefined);
        mockFrameCover.choose.mockResolvedValue(makeCover);
        const failing = what === 'its cover' ? makeCover : job();
        failing.mockRejectedValueOnce(new Error('the queue is down'));
        await expect(
          editing.update('post-1', { caption: 'new', coverTimeMs: 0 }),
        ).rejects.toThrow('the queue is down');
        expect(makeCover).toHaveBeenCalled();
        const { moderateEditedCaption, reembedEditedCaption } =
          mockPostDistributionService;
        expect(moderateEditedCaption).toHaveBeenCalledWith('post-1', 'new');
        expect(reembedEditedCaption).toHaveBeenCalledWith('post-1', 'new');
      },
    );

    it('keeps a post with a collaborator public', async () => {
      mockPrismaService.postCollaborator.findUnique.mockResolvedValueOnce({
        postId: 'post-1',
      });
      await expect(
        editing.update('post-1', { visibility: Visibility.FOLLOWERS }),
      ).rejects.toMatchObject({ errorCode: ErrorCode.COLLAB_REQUIRES_PUBLIC });
      expect(mockPrismaService.post.update).not.toHaveBeenCalled();
    });

    it('lets a post without a collaborator be shown to followers only', async () => {
      mockPrismaService.postCollaborator.findUnique.mockResolvedValueOnce(null);
      mockPrismaService.post.update.mockResolvedValue({
        id: 'post-1',
        media: [],
      });
      await editing.update('post-1', { visibility: Visibility.FOLLOWERS });
      expect(mockPrismaService.post.update).toHaveBeenCalled();
    });

    it('takes a Frame whose cover changed off sale and checks it again with its caption', async () => {
      mockPrismaService.post.update.mockResolvedValue({
        id: 'post-1',
        caption: 'stored caption',
        media: [],
      });

      await editing.update('post-1', { coverImageUrl: '/uploads/cover.webp' });

      expect(mockFrameCover.chooseImage).toHaveBeenCalledWith(
        'post-1',
        '/uploads/cover.webp',
        mockPrismaService,
      );
      expect(mockPrismaService.post.update).toHaveBeenCalledWith(
        expect.objectContaining({
          // Not promotable until checked again.
          data: expect.objectContaining({ moderationPassedAt: null }),
        }),
      );
      expect(
        mockPostDistributionService.moderateEditedCaption,
      ).toHaveBeenCalledWith('post-1', 'stored caption');
    });

    it('keeps a post on sale when only who sees it changes', async () => {
      mockPrismaService.post.update.mockResolvedValue({
        id: 'post-1',
        caption: null,
        media: [],
      });

      await editing.update('post-1', { hideLikes: true });

      expect(
        mockPrismaService.post.update.mock.calls.at(-1)?.[0].data,
      ).not.toHaveProperty('moderationPassedAt');
      expect(
        mockPostDistributionService.moderateEditedCaption,
      ).not.toHaveBeenCalled();
    });

    it('checks a moment chosen as the cover again, with no caption as empty', async () => {
      mockPrismaService.post.update.mockResolvedValue({
        id: 'post-1',
        caption: null,
        media: [],
      });

      await editing.update('post-1', { coverTimeMs: 1200 });

      expect(
        mockPostDistributionService.moderateEditedCaption,
      ).toHaveBeenCalledWith('post-1', '');
    });

    it('should update post caption and visibility', async () => {
      mockPrismaService.post.update.mockResolvedValue({
        id: 'post-1',
        caption: 'new caption',
        visibility: Visibility.PUBLIC,
        media: [],
      });

      const result = await editing.update('post-1', {
        caption: 'new caption',
        visibility: Visibility.PUBLIC,
      });
      expect(result.id).toBe('post-1');
      expect(mockPrismaService.post.update).toHaveBeenCalledWith({
        where: { id: 'post-1' },
        data: {
          caption: 'new caption',
          visibility: Visibility.PUBLIC,
          // Not promotable until the new caption is checked.
          moderationPassedAt: null,
          topic: null,
        },
        include: expect.any(Object),
      });
      // A changed caption is checked again, as a new post is.
      expect(
        mockPostDistributionService.moderateEditedCaption,
      ).toHaveBeenCalledWith('post-1', 'new caption');
      // And embedded again, so its topic follows the new words.
      expect(
        mockPostDistributionService.reembedEditedCaption,
      ).toHaveBeenCalledWith('post-1', 'new caption');
    });

    // A topic of words that are gone would choose ads for others.
    it.each([
      ['Our new song', 'Lisbon', true],
      ['Our new song', '', true],
      ['Our new song', 'Our new song', false],
      [null, '', false],
      ['Our new song', undefined, false],
    ])(
      'changes the words %j for %j: its topic goes with them, %s',
      async (before, caption, goes) => {
        mockPrismaService.post.findUnique.mockResolvedValueOnce({
          caption: before,
        });
        mockPrismaService.post.update.mockResolvedValue({
          id: 'post-1',
          caption: caption ?? before,
          media: [],
        });

        await editing.update('post-1', { caption, coverTimeMs: 1200 });

        const [{ data }] = mockPrismaService.post.update.mock.lastCall ?? [];
        expect('topic' in data).toBe(goes);
        if (goes) expect(data.topic).toBeNull();
      },
    );

    it('embeds an emptied caption again as no words', async () => {
      mockPrismaService.post.update.mockResolvedValue({
        id: 'post-1',
        caption: null,
        media: [],
      });

      await editing.update('post-1', { caption: '' });

      expect(
        mockPostDistributionService.reembedEditedCaption,
      ).toHaveBeenCalledWith('post-1', '');
    });

    it('does not embed the post again when only its cover changes', async () => {
      mockPrismaService.post.update.mockResolvedValue({
        id: 'post-1',
        caption: 'kept',
        media: [],
      });

      await editing.update('post-1', { coverTimeMs: 1200 });

      expect(
        mockPostDistributionService.reembedEditedCaption,
      ).not.toHaveBeenCalled();
    });

    it('turns comments and the like count off or on after posting', async () => {
      mockPrismaService.post.update.mockResolvedValue({
        id: 'post-1',
        media: [],
      });

      await editing.update('post-1', {
        turnOffComments: true,
        hideLikes: false,
      });

      const [{ data }] = mockPrismaService.post.update.mock.calls.at(-1) ?? [
        {},
      ];
      expect(data.turnOffComments).toBe(true);
      expect(data.hideLikes).toBe(false);
      expect(
        mockPostDistributionService.moderateEditedCaption,
      ).not.toHaveBeenCalled();
    });

    it('does not check the post again when its caption is not changed', async () => {
      mockPrismaService.post.update.mockResolvedValue({
        id: 'post-1',
        media: [],
      });

      await editing.update('post-1', { visibility: Visibility.PUBLIC });

      expect(
        mockPostDistributionService.moderateEditedCaption,
      ).not.toHaveBeenCalled();
    });

    it('chooses the cover of a frame before changing its caption', async () => {
      const order: string[] = [];
      mockFrameCover.choose.mockImplementationOnce(async () => {
        order.push('cover');
        return mockMakeCover;
      });
      mockMakeCover.mockImplementationOnce(async () => {
        order.push('image asked for');
      });
      mockPrismaService.$transaction.mockImplementationOnce(async (work) => {
        const done = await work(mockPrismaService);
        order.push('written');
        return done;
      });
      mockPrismaService.post.update.mockImplementation(async () => {
        order.push('caption');
        return { id: 'frame-1', media: [] };
      });

      await editing.update('frame-1', { caption: 'New', coverTimeMs: 3000 });

      // In the transaction of the caption, and of what it does to the ads.
      expect(mockFrameCover.choose).toHaveBeenCalledWith(
        'frame-1',
        3000,
        mockPrismaService,
      );
      expect(order).toEqual(['cover', 'caption', 'written', 'image asked for']);
    });

    it('chooses an image as the cover of a frame before changing its caption, asked about before the transaction opens', async () => {
      const order: string[] = [];
      mockFrameCover.assertImageFor.mockImplementationOnce(async () => {
        order.push('asked');
      });
      mockPrismaService.$transaction.mockImplementationOnce(async (work) => {
        order.push('opened');
        return work(mockPrismaService);
      });
      mockFrameCover.chooseImage.mockImplementationOnce(async () => {
        order.push('cover');
      });
      mockPrismaService.post.update.mockImplementation(async () => {
        order.push('caption');
        return { id: 'frame-1', media: [] };
      });

      await editing.update('frame-1', {
        caption: 'New',
        coverImageUrl: '/uploads/cover.webp',
      });

      expect(mockFrameCover.chooseImage).toHaveBeenCalledWith(
        'frame-1',
        '/uploads/cover.webp',
        mockPrismaService,
      );
      expect(mockFrameCover.assertImageFor).toHaveBeenCalledWith(
        'frame-1',
        '/uploads/cover.webp',
      );
      expect(mockFrameCover.choose).not.toHaveBeenCalled();
      expect(order).toEqual(['asked', 'opened', 'cover', 'caption']);
    });

    it('leaves the caption alone when the cover image is refused', async () => {
      mockFrameCover.assertImageFor.mockRejectedValueOnce(
        new Error('FRAME_COVER_IMAGE_INVALID'),
      );

      await expect(
        editing.update('frame-1', {
          caption: 'New',
          coverImageUrl: '/uploads/cover.mp4',
        }),
      ).rejects.toThrow('FRAME_COVER_IMAGE_INVALID');
      expect(mockPrismaService.post.update).not.toHaveBeenCalled();
    });

    it('takes a cover at the very start of the video', async () => {
      mockPrismaService.post.update.mockResolvedValue({
        id: 'frame-1',
        media: [],
      });

      await editing.update('frame-1', { coverTimeMs: 0 });

      expect(mockFrameCover.choose).toHaveBeenCalledWith(
        'frame-1',
        0,
        mockPrismaService,
      );
    });

    it('leaves the caption alone when the post has no cover to choose', async () => {
      mockFrameCover.choose.mockRejectedValueOnce(
        new BadRequestException('Only a frame has a cover to choose'),
      );

      await expect(
        editing.update('post-1', { caption: 'New', coverTimeMs: 3000 }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mockPrismaService.post.update).not.toHaveBeenCalled();
    });

    it('does not touch the cover when none is asked for', async () => {
      mockPrismaService.post.update.mockResolvedValue({
        id: 'post-1',
        media: [],
      });

      await editing.update('post-1', { caption: 'New' });

      expect(mockFrameCover.choose).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    const txFor = (held: unknown[]) => ({
      $queryRaw: vi.fn().mockResolvedValue(held),
      post: { update: vi.fn().mockResolvedValue({ id: 'post-1' }) },
      postMedia: {
        findMany: vi.fn().mockResolvedValue([
          {
            url: 'https://cdn/img.jpg',
            standardUrl: 'https://cdn/img-std.jpg',
            thumbnailUrl: null,
          },
        ]),
      },
    });

    it("moves the post to Recently deleted and makes its files the author's only, in one transaction", async () => {
      const tx = txFor([{ profileId: 'me', deletedAt: null }]);
      mockPrismaService.$transaction.mockImplementationOnce((cb) => cb(tx));
      mockPrismaService.post.delete.mockClear();

      await editing.remove('post-1');

      // Locked first: a restore or a second delete waits for this one.
      const [sql, id] = tx.$queryRaw.mock.calls[0];
      expect(sql.join('?')).toContain('FOR UPDATE');
      expect(id).toBe('post-1');
      expect(tx.post.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'post-1' },
          data: { deletedAt: expect.any(Date) },
        }),
      );
      // Nothing is deleted: comments, likes and files wait with the post.
      expect(mockPrismaService.post.delete).not.toHaveBeenCalled();
      expect(mockStoredFiles.release).not.toHaveBeenCalled();
      expect(mockStoredFiles.detachDeleted).toHaveBeenCalledWith(
        'me',
        ['https://cdn/img.jpg', 'https://cdn/img-std.jpg', null],
        tx,
      );
      expect(
        (mockPrismaService.$transaction.mock.calls.at(-1) as unknown[])[1],
      ).toEqual({ timeout: 30_000, maxWait: 5_000 });
    });

    it('fails, and so keeps the post shown, when its files cannot be marked', async () => {
      const tx = txFor([{ profileId: 'me', deletedAt: null }]);
      mockPrismaService.$transaction.mockImplementationOnce((cb) => cb(tx));
      mockStoredFiles.detachDeleted.mockRejectedValueOnce(new Error('db down'));

      await expect(editing.remove('post-1')).rejects.toThrow('db down');
    });

    it('answers not found for a post that is missing or already deleted', async () => {
      for (const held of [[], [{ profileId: 'me', deletedAt: new Date() }]]) {
        const tx = txFor(held);
        mockPrismaService.$transaction.mockImplementationOnce((cb) => cb(tx));
        await expect(editing.remove('post-1')).rejects.toThrow(
          'Post not found',
        );
        expect(tx.post.update).not.toHaveBeenCalled();
      }
    });
  });

  describe('adminRemove', () => {
    it('throws NotFoundException when post does not exist', async () => {
      mockPrismaService.post.findUnique.mockResolvedValueOnce(null);
      await expect(editing.adminRemove('not-found')).rejects.toThrow(
        'Post not found',
      );
      expect(mockEventEmitter.emit).not.toHaveBeenCalled();
    });

    it('marks the post removed, keeps it with its files and tells its author', async () => {
      mockPrismaService.post.findUnique.mockResolvedValueOnce({
        id: 'p-admin',
      });
      mockPrismaService.post.update.mockResolvedValueOnce({
        id: 'p-admin',
        profileId: 'author-1',
        moderationStatus: 'REMOVED',
      });

      await editing.adminRemove('p-admin');
      expect(mockPrismaService.post.update).toHaveBeenCalledWith({
        where: { id: 'p-admin' },
        data: {
          moderationStatus: 'REMOVED',
          moderationNote: undefined,
          moderatedAt: expect.any(Date),
        },
        select: { id: true, profileId: true, moderationStatus: true },
      });
      expect(mockPrismaService.post.delete).not.toHaveBeenCalled();
      expect(mockStoredFiles.release).not.toHaveBeenCalled();
      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        'notification.create',
        expect.objectContaining({
          recipientId: 'author-1',
          type: 'MODERATION',
          postId: 'p-admin',
          targetType: 'post_removed',
          targetId: 'p-admin',
        }),
      );
    });
  });
});
