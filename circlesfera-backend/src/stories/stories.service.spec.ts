import { NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Story } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeKeysetCursor } from '../common/pagination/keyset.util.js';
import { assertVideoUrlDuration } from '../common/utils/media-duration.util.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StoryStickersService } from '../story-stickers/story-stickers.service.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import {
  DELETION_TRANSACTION,
  StoredFilesService,
} from '../uploads/services/stored-files.service.js';
import { UploadsService } from '../uploads/uploads.service.js';
import type { CreateStoryDto } from './dto/create-story.dto.js';
import { StoriesService } from './stories.service.js';

// Every file in these tests is the sending Profile's own unless a test says so.
const mockStoredFiles = {
  assertOwnedBy: vi.fn().mockResolvedValue(undefined),
  record: vi.fn().mockResolvedValue(undefined),
  // No video has its stream made yet unless a test says so.
  streamsOf: vi.fn().mockResolvedValue(new Map()),
  detachDeleted: vi.fn().mockResolvedValue(undefined),
};

vi.mock('../common/utils/media-duration.util.js', () => ({
  assertVideoUrlDuration: vi.fn().mockResolvedValue(undefined),
}));

describe('StoriesService', () => {
  let service: StoriesService;
  let eventEmitter: EventEmitter2;
  let systemSettingsService: SystemSettingsService;
  let mockAiQueue: { add: ReturnType<typeof vi.fn> };
  let mockUploadsService: {
    deleteFile: ReturnType<typeof vi.fn>;
    deleteContentFiles: ReturnType<typeof vi.fn>;
    releaseContentFiles: ReturnType<typeof vi.fn>;
    ownsUrl: ReturnType<typeof vi.fn>;
    enqueueStoryOverlay: ReturnType<typeof vi.fn>;
  };

  const mockPrismaService = {
    user: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
    },
    $transaction: vi.fn((cb) => cb(mockPrismaService)),
    block: { findFirst: vi.fn().mockResolvedValue(null) },
    story: {
      create: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
      deleteMany: vi.fn(),
      delete: vi.fn(),
    },
    follow: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    profile: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      // Everyone lets anyone mention them unless a test says otherwise.
      findMany: vi.fn(({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(
          where.id.in.map((id) => ({
            id,
            mentionsFrom: 'EVERYONE',
            manualTagApproval: false,
          })),
        ),
      ),
    },
    closeFriend: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    storyView: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      findMany: vi.fn(),
    },
    storyReaction: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn(),
    },
    audio: {
      findUnique: vi.fn(),
    },
    place: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
    media: {
      create: vi.fn().mockResolvedValue({ id: 'media-1' }),
    },
    platformSubscription: { count: vi.fn(async () => 0) },
    // No highlight holds a story unless a test says otherwise.
    highlightStory: { findMany: vi.fn().mockResolvedValue([]) },
  };

  let module: TestingModule;

  beforeEach(async () => {
    mockAiQueue = { add: vi.fn().mockResolvedValue({ id: 'ai-job-1' }) };
    mockUploadsService = {
      deleteFile: vi.fn().mockResolvedValue(undefined),
      deleteContentFiles: vi.fn().mockResolvedValue([]),
      releaseContentFiles: vi.fn().mockResolvedValue(undefined),
      ownsUrl: vi.fn(() => true),
      enqueueStoryOverlay: vi.fn().mockResolvedValue(undefined),
    };

    module = await Test.createTestingModule({
      providers: [
        StoriesService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: StoredFilesService, useValue: mockStoredFiles },
        { provide: 'BullQueue_ai-processing', useValue: mockAiQueue },
        { provide: UploadsService, useValue: mockUploadsService },
        { provide: EventEmitter2, useValue: { emit: vi.fn() } },
        {
          provide: SystemSettingsService,
          useValue: { isEnabled: vi.fn(async () => true) },
        },
        {
          provide: StoryStickersService,
          useValue: {
            createForStory: vi.fn(async (): Promise<string[]> => []),
            assertLinkHostsPublic: vi.fn(async () => undefined),
            forFeed: vi.fn((stickers: unknown[] = []) => stickers),
            mentionNames: vi.fn(async () => new Map()),
            blockedLinkDomains: vi.fn(async () => new Set(['evil.example'])),
            sharedPostCards: vi.fn(async () => new Map()),
          },
        },
      ],
    }).compile();

    service = module.get<StoriesService>(StoriesService);
    eventEmitter = module.get<EventEmitter2>(EventEmitter2);
    systemSettingsService = module.get<SystemSettingsService>(
      SystemSettingsService,
    );
    vi.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    it("refuses another Profile's stored file before creating anything", async () => {
      mockStoredFiles.assertOwnedBy.mockRejectedValueOnce(
        new Error('FILE_NOT_OWNED'),
      );

      await expect(
        service.create('user-1', {
          url: '/uploads/a.jpg',
          standardUrl: '/uploads/b.webp',
          thumbnailUrl: '/uploads/c.webp',
          overlayUrl: '/uploads/d.png',
          mediaType: 'image',
        } as never),
      ).rejects.toThrow('FILE_NOT_OWNED');
      expect(mockStoredFiles.assertOwnedBy).toHaveBeenCalledWith('user-1', [
        '/uploads/a.jpg',
        '/uploads/b.webp',
        '/uploads/c.webp',
        '/uploads/d.png',
      ]);
      expect(mockPrismaService.story.create).not.toHaveBeenCalled();
    });

    describe('a video story and its painted layer', () => {
      const video = 'https://cdn.example.com/circlesfera/v.mp4';
      const layer = 'https://cdn.example.com/circlesfera/l.png';

      it('takes a video only from its own storage', async () => {
        mockUploadsService.ownsUrl.mockImplementation(
          (url: string) => url !== video,
        );

        await expect(
          service.create('user-1', { url: video, mediaType: 'video' }),
        ).rejects.toThrow('STORY_MEDIA_NOT_OURS');
        expect(mockPrismaService.story.create).not.toHaveBeenCalled();
      });

      it('takes a layer only on a video, and only from its own storage', async () => {
        await expect(
          service.create('user-1', { url: 'p.jpg', overlayUrl: layer }),
        ).rejects.toThrow('STORY_OVERLAY_ONLY_ON_VIDEO');

        mockUploadsService.ownsUrl.mockImplementation(
          (url: string) => url !== layer,
        );
        await expect(
          service.create('user-1', {
            url: video,
            mediaType: 'video',
            overlayUrl: layer,
          }),
        ).rejects.toThrow('STORY_MEDIA_NOT_OURS');
        expect(mockPrismaService.story.create).not.toHaveBeenCalled();
      });

      it('keeps the layer, has it joined to the video, and has it moderated too', async () => {
        mockPrismaService.story.create.mockResolvedValueOnce({
          id: 'story-vid',
          url: video,
          mediaType: 'video',
          overlayUrl: layer,
          thumbnailUrl: null,
        } as unknown as Story);

        await service.create('user-1', {
          url: video,
          mediaType: 'video',
          overlayUrl: layer,
        });

        // Its length is read of a file its own storage answers for.
        const [kind, read, ownsUrl] =
          vi.mocked(assertVideoUrlDuration).mock.lastCall ?? [];
        expect([kind, read]).toEqual(['STORY', video]);
        mockUploadsService.ownsUrl.mockImplementation(
          (url: string) => url === video,
        );
        expect([ownsUrl?.(video), ownsUrl?.(layer)]).toEqual([true, false]);
        expect(mockPrismaService.story.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ url: video, overlayUrl: layer }),
          }),
        );
        expect(mockUploadsService.enqueueStoryOverlay).toHaveBeenCalledWith(
          'story-vid',
        );
        expect(mockAiQueue.add).toHaveBeenCalledWith(
          'moderate-content',
          expect.objectContaining({ mediaUrls: [video, layer] }),
        );
      });

      it('joins nothing for a story without a layer', async () => {
        mockPrismaService.story.create.mockResolvedValueOnce({
          id: 'story-vid',
          url: video,
          mediaType: 'video',
          overlayUrl: null,
        } as unknown as Story);

        await service.create('user-1', { url: video, mediaType: 'video' });

        expect(mockPrismaService.story.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ overlayUrl: null }),
          }),
        );
        expect(mockUploadsService.enqueueStoryOverlay).not.toHaveBeenCalled();
      });
    });

    it('throws ForbiddenException when content posting is disabled', async () => {
      vi.spyOn(systemSettingsService, 'isEnabled').mockResolvedValueOnce(false);

      await expect(
        service.create('user-1', { url: 'test.jpg' }),
      ).rejects.toThrow('CONTENT_POSTING_DISABLED');
    });

    it('throws BadRequestException if audioId is not found in database', async () => {
      mockPrismaService.audio.findUnique.mockResolvedValueOnce(null);

      await expect(
        service.create('user-1', { url: 'test.jpg', audioId: 'aud-404' }),
      ).rejects.toThrow('AUDIO_NOT_FOUND');
    });

    it('should create a story with audio, place attachment, and background moderation', async () => {
      mockPrismaService.audio.findUnique.mockResolvedValueOnce({
        id: 'aud-1',
        duration: 60,
      });
      mockPrismaService.place.findUnique.mockResolvedValueOnce({
        id: 'pl-1',
        name: 'Madrid Central',
        fullName: 'Madrid Central, Spain',
      });
      const dto: CreateStoryDto = {
        url: 'https://cdn.example.com/story.mp4',
        mediaType: 'video',
        audioId: 'aud-1',
        audioStartMs: 5000,
        placeId: 'pl-1',
      };
      mockPrismaService.story.create.mockResolvedValue({
        id: 'story-1',
        ...dto,
        thumbnailUrl: 'https://cdn.example.com/thumb.jpg',
      } as unknown as Story);

      const result = await service.create('user-1', dto);

      expect(result.id).toBe('story-1');
      expect(mockPrismaService.story.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            profileId: 'user-1',
            url: dto.url,
            audioId: 'aud-1',
            audioStartMs: 5000,
            placeId: 'pl-1',
            location: 'Madrid Central, Spain',
          }),
        }),
      );
      expect(mockAiQueue.add).toHaveBeenCalledWith('moderate-content', {
        targetId: 'story-1',
        targetType: 'STORY',
        text: '',
        mediaUrls: ['https://cdn.example.com/thumb.jpg'],
      });
    });

    it('saves the stickers of the story in the same transaction', async () => {
      const stickers = module.get(StoryStickersService);
      mockPrismaService.story.create.mockResolvedValue({
        id: 'story-1',
        url: 'https://cdn.example.com/story.png',
      } as unknown as Story);
      const poll = {
        kind: 'POLL' as const,
        settings: { question: 'Q', options: ['a', 'b'] },
        x: 0,
        y: -0.2,
        scale: 1,
        rotation: 0,
      };

      await service.create('user-1', {
        url: 'https://cdn.example.com/story.png',
        stickers: [poll],
      });

      expect(stickers.createForStory).toHaveBeenCalledWith(
        expect.anything(),
        'story-1',
        'user-1',
        [poll],
        null,
        null,
      );
    });

    describe('how long it is shown', () => {
      const HOUR = 60 * 60 * 1000;
      const story = { url: 'https://cdn.example.com/story.png' };
      const created = () =>
        mockPrismaService.story.create.mock.calls.at(-1)?.[0].data;

      beforeEach(() => {
        vi.useFakeTimers({ now: new Date('2027-01-10T10:00:00Z') });
        mockPrismaService.story.create.mockResolvedValue({
          id: 'story-1',
          ...story,
        } as unknown as Story);
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it('is a day when nothing is asked, with no plan looked at', async () => {
        await service.create('user-1', story);

        expect(created()).toMatchObject({
          lastsHours: 24,
          expiresAt: new Date(Date.now() + 24 * HOUR),
        });
        expect(
          mockPrismaService.platformSubscription.count,
        ).not.toHaveBeenCalled();
      });

      it('is two days when asked for with a plan that includes it', async () => {
        mockPrismaService.platformSubscription.count.mockResolvedValueOnce(1);

        await service.create('user-1', { ...story, lastsHours: 48 });

        expect(created()).toMatchObject({
          lastsHours: 48,
          expiresAt: new Date(Date.now() + 48 * HOUR),
        });
        expect(
          mockPrismaService.platformSubscription.count,
        ).toHaveBeenCalledWith({
          where: expect.objectContaining({
            profileId: 'user-1',
            plan: { features: { has: 'stories_plus' } },
          }),
        });
      });

      it('is refused past a day without such a plan, before anything is stored', async () => {
        await expect(
          service.create('user-1', { ...story, lastsHours: 48 }),
        ).rejects.toMatchObject({
          errorCode: 'STORY_LENGTH_NEEDS_PLAN',
          status: 403,
        });

        expect(mockPrismaService.media.create).not.toHaveBeenCalled();
        expect(mockPrismaService.story.create).not.toHaveBeenCalled();
      });

      it('tells whether the Profile has Stories Plus', async () => {
        await expect(service.plus('user-1')).resolves.toEqual({ plus: false });
        mockPrismaService.platformSubscription.count.mockResolvedValueOnce(1);
        await expect(service.plus('user-1')).resolves.toEqual({ plus: true });
      });
    });

    it('checks the hosts of its links before the transaction opens', async () => {
      const stickers = module.get(StoryStickersService);
      const link = {
        kind: 'LINK' as const,
        settings: { url: 'https://shop.example.com' },
        x: 0,
        y: 0,
        scale: 1,
        rotation: 0,
      };
      vi.mocked(stickers.assertLinkHostsPublic).mockRejectedValueOnce(
        new Error('LINK_HOST_NOT_ALLOWED'),
      );
      const before = mockPrismaService.$transaction.mock.calls.length;

      await expect(
        service.create('user-1', {
          url: 'https://cdn.example.com/story.png',
          stickers: [link],
        }),
      ).rejects.toThrow('LINK_HOST_NOT_ALLOWED');

      expect(stickers.assertLinkHostsPublic).toHaveBeenCalledWith([link]);
      expect(mockPrismaService.$transaction.mock.calls.length).toBe(before);
    });

    describe('a mention on the story', () => {
      const mentionOf = (profileId: string) => ({
        kind: 'MENTION' as const,
        settings: { profileId },
        x: 0,
        y: 0,
        scale: 1,
        rotation: 0,
      });

      beforeEach(() => {
        mockPrismaService.story.create.mockResolvedValue({
          id: 'story-1',
          url: 'https://cdn.example.com/story.png',
        } as unknown as Story);
      });

      it('tells the person mentioned, linked to the story, when they can see it', async () => {
        const stickers = module.get(StoryStickersService);
        vi.mocked(stickers.createForStory).mockResolvedValueOnce(['p-ana']);
        mockPrismaService.story.findUnique.mockResolvedValueOnce({
          profileId: 'user-1',
          expiresAt: new Date(Date.now() + 3_600_000),
          isCloseFriendsOnly: false,
          profile: { privacyLevel: 'PUBLIC' },
        });

        await service.create('user-1', {
          url: 'https://cdn.example.com/story.png',
          stickers: [mentionOf('p-ana')],
        });

        expect(eventEmitter.emit).toHaveBeenCalledWith('notification.create', {
          recipientId: 'p-ana',
          senderId: 'user-1',
          type: 'MENTION',
          notice: { key: 'mentioned_in_story' },
          targetType: 'story',
          targetId: 'story-1',
        });
      });

      it('tells no one who takes mentions only from those they follow, or from nobody', async () => {
        const stickers = module.get(StoryStickersService);
        vi.mocked(stickers.createForStory).mockResolvedValueOnce([
          'p-shy',
          'p-closed',
        ]);
        mockPrismaService.profile.findMany.mockResolvedValueOnce([
          { id: 'p-shy', mentionsFrom: 'FOLLOWING', manualTagApproval: false },
          { id: 'p-closed', mentionsFrom: 'NOBODY', manualTagApproval: false },
        ]);
        // p-shy does not follow the author.
        mockPrismaService.follow.findMany.mockResolvedValueOnce([]);
        // Both could see the story.
        const visible = {
          profileId: 'user-1',
          expiresAt: new Date(Date.now() + 3_600_000),
          isCloseFriendsOnly: false,
          profile: { privacyLevel: 'PUBLIC' },
        };
        mockPrismaService.story.findUnique.mockResolvedValue(visible);

        await service
          .create('user-1', {
            url: 'https://cdn.example.com/story.png',
            stickers: [mentionOf('p-shy'), mentionOf('p-closed')],
          })
          .finally(() => mockPrismaService.story.findUnique.mockReset());

        expect(mockPrismaService.follow.findMany).toHaveBeenCalledWith({
          where: {
            followerId: { in: ['p-shy'] },
            followingId: 'user-1',
            status: 'ACCEPTED',
          },
          select: { followerId: true },
        });
        expect(eventEmitter.emit).not.toHaveBeenCalledWith(
          'notification.create',
          expect.anything(),
        );
      });

      it('tells no one who cannot see the story', async () => {
        const stickers = module.get(StoryStickersService);
        vi.mocked(stickers.createForStory).mockResolvedValueOnce(['p-out']);
        // Close friends only, and the person is not on the list.
        mockPrismaService.story.findUnique.mockResolvedValueOnce({
          profileId: 'user-1',
          expiresAt: new Date(Date.now() + 3_600_000),
          isCloseFriendsOnly: true,
          profile: { privacyLevel: 'PUBLIC' },
        });
        mockPrismaService.closeFriend.findUnique.mockResolvedValueOnce(null);

        await service.create('user-1', {
          url: 'https://cdn.example.com/story.png',
          stickers: [mentionOf('p-out')],
        });

        expect(eventEmitter.emit).not.toHaveBeenCalledWith(
          'notification.create',
          expect.anything(),
        );
      });

      it('once a scheduled story is published, tells the people it mentions, once each and not its author, and moderates it', async () => {
        mockPrismaService.story.findUnique
          .mockResolvedValueOnce({
            id: 'story-9',
            profileId: 'user-1',
            url: 'https://cdn.example.com/s.png',
            thumbnailUrl: null,
            overlayUrl: null,
            stickers: [
              { settings: { profileId: 'p-ana' } },
              { settings: { profileId: 'p-ana' } },
              { settings: { profileId: 'user-1' } },
            ],
          })
          // Whether Ana can see it.
          .mockResolvedValueOnce({
            profileId: 'user-1',
            expiresAt: new Date(Date.now() + 3_600_000),
            isCloseFriendsOnly: false,
            profile: { privacyLevel: 'PUBLIC' },
          });

        await service.announcePublished('story-9');

        expect(eventEmitter.emit).toHaveBeenCalledTimes(1);
        expect(eventEmitter.emit).toHaveBeenCalledWith(
          'notification.create',
          expect.objectContaining({
            recipientId: 'p-ana',
            targetId: 'story-9',
          }),
        );
        expect(mockAiQueue.add).toHaveBeenCalledWith(
          'moderate-content',
          expect.objectContaining({
            targetId: 'story-9',
            mediaUrls: ['https://cdn.example.com/s.png'],
          }),
        );
      });

      it('announces nothing for a story gone before it was published', async () => {
        mockPrismaService.story.findUnique.mockResolvedValueOnce(null);

        await service.announcePublished('gone');

        expect(eventEmitter.emit).not.toHaveBeenCalled();
        expect(mockAiQueue.add).not.toHaveBeenCalled();
      });

      it('tells no one while the story is scheduled', async () => {
        const stickers = module.get(StoryStickersService);
        vi.mocked(stickers.createForStory).mockResolvedValueOnce(['p-ana']);

        await service.create('user-1', {
          url: 'https://cdn.example.com/story.png',
          scheduledAt: new Date(Date.now() + 1_000_000),
          stickers: [mentionOf('p-ana')],
        });

        expect(eventEmitter.emit).not.toHaveBeenCalled();
      });
    });

    it('creates scheduled story without queuing immediate moderation', async () => {
      const futureDate = new Date(Date.now() + 1000000).toISOString();
      mockPrismaService.story.create.mockResolvedValue({
        id: 'story-sched',
        scheduledAt: new Date(futureDate),
      } as unknown as Story);

      const res = await service.create('user-1', {
        url: 'test.jpg',
        scheduledAt: new Date(futureDate),
      });
      expect(res.id).toBe('story-sched');
      expect(mockAiQueue.add).not.toHaveBeenCalled();
    });

    it('publishes a video story with the stream and cover its video already has', async () => {
      const url = '/uploads/v.mp4';
      const stream = {
        standardUrl: '/uploads/v/master.m3u8',
        thumbnailUrl: '/uploads/v/thumb.jpg',
      };
      mockStoredFiles.streamsOf.mockResolvedValueOnce(new Map([[url, stream]]));
      mockPrismaService.media.create.mockResolvedValueOnce({ id: 'media-1' });
      mockPrismaService.story.create.mockResolvedValueOnce({
        id: 'story-vid',
        url,
        media: { url, status: 'READY', ...stream },
      } as unknown as Story);

      await service.create('user-1', { url, mediaType: 'video' });

      expect(mockStoredFiles.streamsOf).toHaveBeenCalledWith(
        mockPrismaService,
        [url],
      );
      expect(mockPrismaService.media.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ url, status: 'READY', ...stream }),
      });
      expect(mockPrismaService.story.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ url, ...stream }),
        }),
      );
    });

    it('creates a linked Media row as PENDING for a video with no standardUrl yet, and returns its status', async () => {
      mockPrismaService.media.create.mockResolvedValueOnce({
        id: 'media-pending-1',
      });
      mockPrismaService.story.create.mockResolvedValueOnce({
        id: 'story-vid',
        url: 'https://cdn.example.com/story.mp4',
        mediaType: 'video',
        media: {
          url: 'https://cdn.example.com/story.mp4',
          standardUrl: null,
          thumbnailUrl: null,
          status: 'PENDING',
        },
      } as unknown as Story);

      const result = await service.create('user-1', {
        url: 'https://cdn.example.com/story.mp4',
        mediaType: 'video',
      });

      expect(mockPrismaService.media.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          kind: 'VIDEO',
          status: 'PENDING',
          url: 'https://cdn.example.com/story.mp4',
        }),
      });
      expect(mockPrismaService.story.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ mediaId: 'media-pending-1' }),
        }),
      );
      expect((result as unknown as { status: string }).status).toBe('PENDING');
    });
  });

  describe('findAll', () => {
    it('passes each story’s track to its music sticker', async () => {
      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'user-2' },
      ]);
      mockPrismaService.story.findMany.mockResolvedValue([
        {
          id: 's-m',
          profileId: 'user-2',
          audio: { title: 'Luz', artist: 'Ana', thumbnailUrl: null },
        },
      ]);
      const stickers = module.get(StoryStickersService);

      await service.findAll('user-1');

      expect(vi.mocked(stickers.forFeed).mock.calls[0][2]?.track).toEqual({
        title: 'Luz',
        artist: 'Ana',
        cover: null,
      });
    });

    it('takes the links off a story while its author is banned or suspended, and passes the blocked domains', async () => {
      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'user-2' },
      ]);
      const later = new Date(Date.now() + 3_600_000);
      mockPrismaService.story.findMany.mockResolvedValue([
        { id: 's-ok', profileId: 'user-2', profile: { suspendedUntil: null } },
        {
          id: 's-ban',
          profileId: 'user-2',
          profile: { isAccountBanned: true },
        },
        {
          id: 's-sus',
          profileId: 'user-2',
          profile: { suspendedUntil: later },
        },
      ]);
      const stickers = module.get(StoryStickersService);

      const shown = await service.findAll('user-1');

      const passed = vi
        .mocked(stickers.forFeed)
        .mock.calls.map((call) => call[2]);
      expect(passed.map((n) => n?.linksOff)).toEqual([false, true, true]);
      // The sanction is read, never shown to who watches the story.
      for (const story of shown as { profile: object }[]) {
        expect(story.profile).not.toHaveProperty('isAccountBanned');
        expect(story.profile).not.toHaveProperty('suspendedUntil');
      }
      expect(
        mockPrismaService.story.findMany.mock.calls.at(-1)?.[0].include.profile
          .select,
      ).toMatchObject({ isAccountBanned: true, suspendedUntil: true });
      expect(passed[0]?.blockedDomains).toEqual(new Set(['evil.example']));
    });

    it('should return stories with visibility filters for authenticated user', async () => {
      const profileId = 'user-1';
      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'user-2' },
      ]);
      mockPrismaService.story.findMany.mockResolvedValue([
        { id: 'public-1', profileId: 'user-2', isCloseFriendsOnly: false },
        { id: 'cf-1', profileId: 'user-2', isCloseFriendsOnly: true },
      ]);
      mockPrismaService.closeFriend.findUnique.mockResolvedValue(null); // Not a close friend

      const result = await service.findAll(profileId);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('public-1');
    });

    it('shows a story until it ends, however long ago it was shared', async () => {
      mockPrismaService.follow.findMany.mockResolvedValue([]);
      mockPrismaService.story.findMany.mockResolvedValue([]);

      await service.findAll('user-1');

      const where =
        mockPrismaService.story.findMany.mock.calls.at(-1)?.[0].where;
      expect(where.expiresAt).toEqual({ gt: expect.any(Date) });
      expect(where).not.toHaveProperty('createdAt');
    });

    it('sends each story with its stickers, and its first poll and question as apps already installed read them', async () => {
      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'user-2' },
      ]);
      const poll = {
        id: 'st-poll',
        kind: 'POLL',
        settings: { question: 'Q', options: ['a', 'b'] },
        x: 0.1,
        y: -0.2,
        scale: 1,
        rotation: 5,
      };
      const tag = {
        ...poll,
        id: 'st-tag',
        kind: 'HASHTAG',
        settings: { tag: 'a' },
      };
      mockPrismaService.story.findMany.mockResolvedValue([
        {
          id: 's-1',
          profileId: 'user-2',
          isCloseFriendsOnly: false,
          stickers: [tag, poll],
        },
      ]);

      const [story] = (await service.findAll('user-1')) as any[];

      expect(story.stickers).toEqual([tag, poll]);
      expect(story.poll).toEqual({
        id: 'st-poll',
        stickerX: 0.1,
        stickerY: -0.2,
        stickerScale: 1,
        stickerRotation: 5,
      });
      expect(story.qnaBox).toBeNull();
    });

    it('names the people mentioned and the place of each story, for the viewer', async () => {
      const stickers = module.get(StoryStickersService);
      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'user-2' },
      ]);
      const mention = { id: 'st-m', kind: 'MENTION', settings: {} };
      mockPrismaService.story.findMany.mockResolvedValue([
        {
          id: 's-1',
          profileId: 'user-2',
          isCloseFriendsOnly: false,
          place: { name: 'Madrid' },
          stickers: [mention],
        },
        { id: 's-2', profileId: 'user-2', isCloseFriendsOnly: false },
      ]);
      const usernames = new Map([['p-ana', 'ana']]);
      vi.mocked(stickers.mentionNames).mockResolvedValueOnce(usernames);

      await service.findAll('user-1');

      expect(stickers.mentionNames).toHaveBeenCalledWith([mention], 'user-1');
      // The cards of shared posts are checked for this viewer too.
      expect(stickers.sharedPostCards).toHaveBeenCalledWith(
        [mention],
        'user-1',
      );
      expect(stickers.forFeed).toHaveBeenCalledWith([mention], false, {
        usernames,
        placeName: 'Madrid',
        track: null,
        blockedDomains: expect.any(Set),
        sharedPosts: expect.any(Map),
        linksOff: false,
      });
      expect(stickers.forFeed).toHaveBeenCalledWith([], false, {
        usernames,
        placeName: null,
        track: null,
        blockedDomains: expect.any(Set),
        sharedPosts: expect.any(Map),
        linksOff: false,
      });
    });

    it('should allow viewing own close friends story', async () => {
      const profileId = 'user-1';
      mockPrismaService.follow.findMany.mockResolvedValue([]);
      mockPrismaService.story.findMany.mockResolvedValue([
        { id: 'cf-own', profileId: 'user-1', isCloseFriendsOnly: true },
      ]);

      const result = await service.findAll(profileId);

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('cf-own');
    });
  });

  describe('listFor', () => {
    const later = new Date(Date.now() + 3_600_000);
    const row = {
      id: 's-1',
      profileId: 'author-1',
      url: 'https://cdn.example.com/full.jpg',
      standardUrl: null,
      thumbnailUrl: null,
      isCloseFriendsOnly: false,
      profile: {
        id: 'author-1',
        isAccountBanned: false,
        suspendedUntil: later,
      },
      stickers: [],
      media: {
        url: 'https://cdn.example.com/media.jpg',
        standardUrl: 'https://cdn.example.com/media-std.jpg',
        thumbnailUrl: 'https://cdn.example.com/media-thumb.jpg',
        status: 'READY',
      },
      _count: { views: 3 },
      views: [{ id: 'view-1' }],
    };

    it('gives the stories a filter names in the shape an app plays them', async () => {
      mockPrismaService.story.findMany.mockResolvedValue([row]);
      const where = { id: { in: ['s-1'] } };

      const shown = await service.listFor(where, 'viewer-1');

      // Its files are its own fields, not in `media`: an app tells it from a
      // post by that.
      expect(shown).toEqual([
        {
          id: 's-1',
          profileId: 'author-1',
          url: 'https://cdn.example.com/media.jpg',
          standardUrl: 'https://cdn.example.com/media-std.jpg',
          thumbnailUrl: 'https://cdn.example.com/media-thumb.jpg',
          status: 'READY',
          isCloseFriendsOnly: false,
          profile: { id: 'author-1' },
          stickers: [],
          poll: null,
          qnaBox: null,
          _count: { views: 3 },
          isViewed: true,
        },
      ]);
      const [asked] = mockPrismaService.story.findMany.mock.calls.at(-1) ?? [];
      expect(asked.where).toBe(where);
      expect(asked.include.views).toEqual({ where: { viewerId: 'viewer-1' } });
      // What moderation wrote is left out by default, and not asked for.
      expect(asked).not.toHaveProperty('omit');
    });

    it('gives a story as the tray does', async () => {
      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'author-1' },
      ]);
      mockPrismaService.story.findMany.mockResolvedValue([row]);

      expect(await service.listFor({ id: 's-1' }, 'viewer-1')).toEqual(
        await service.findAll('viewer-1'),
      );
    });
  });

  describe('a story that was once priced', () => {
    it('is shown whole, with all its addresses', async () => {
      mockPrismaService.follow.findMany.mockResolvedValue([
        { followingId: 'author-1' },
      ]);
      mockPrismaService.story.findMany.mockResolvedValue([
        {
          id: 'once-priced',
          profileId: 'author-1',
          url: 'https://cdn.example.com/full.jpg',
          standardUrl: 'https://cdn.example.com/full-std.jpg',
          thumbnailUrl: 'https://cdn.example.com/thumb.jpg',
          isCloseFriendsOnly: false,
        },
      ]);

      const [story] = await service.findAll('viewer-1');
      expect(story).not.toHaveProperty('isLocked');
      expect(story.url).toBe('https://cdn.example.com/full.jpg');
      expect(story.standardUrl).toBe('https://cdn.example.com/full-std.jpg');
    });
  });

  describe('view', () => {
    const publicStory = {
      profileId: 'author-1',
      expiresAt: new Date(Date.now() + 3_600_000),
      isCloseFriendsOnly: false,
      profile: { privacyLevel: 'PUBLIC' },
    };

    beforeEach(() => {
      mockPrismaService.story.findUnique.mockResolvedValue(publicStory);
    });

    it('rejects views across a block, and on close-friends stories for non-members', async () => {
      mockPrismaService.block.findFirst.mockResolvedValueOnce({ id: 'b1' });
      await expect(service.view('story-1', 'viewer-1')).rejects.toThrow(
        NotFoundException,
      );

      mockPrismaService.story.findUnique.mockResolvedValueOnce({
        ...publicStory,
        isCloseFriendsOnly: true,
      });
      await expect(service.view('story-1', 'viewer-1')).rejects.toThrow(
        NotFoundException,
      );
      expect(mockPrismaService.storyView.create).not.toHaveBeenCalled();
    });

    it('counts the view of a public story by someone who does not follow its author', async () => {
      mockPrismaService.follow.findUnique.mockReset().mockResolvedValue(null);
      mockPrismaService.storyView.findUnique.mockResolvedValue(null);
      mockPrismaService.storyView.create.mockResolvedValue({ id: 'view-1' });

      await expect(service.view('story-1', 'stranger')).resolves.toEqual({
        id: 'view-1',
      });
      expect(mockPrismaService.storyView.create).toHaveBeenCalledWith({
        data: { storyId: 'story-1', viewerId: 'stranger' },
      });
    });

    it('answers NotFound for a missing story', async () => {
      mockPrismaService.story.findUnique.mockResolvedValue(null);

      await expect(service.view('story-1', 'viewer-1')).rejects.toThrow(
        NotFoundException,
      );
      expect(mockPrismaService.storyView.create).not.toHaveBeenCalled();
    });

    it('lets the author view their own close-friends story without access checks', async () => {
      mockPrismaService.story.findUnique.mockResolvedValue({
        ...publicStory,
        isCloseFriendsOnly: true,
      });
      mockPrismaService.storyView.findUnique.mockResolvedValue(null);
      mockPrismaService.storyView.create.mockResolvedValue({ id: 'view-1' });

      const result = await service.view('story-1', 'author-1');

      expect(result.id).toBe('view-1');
      expect(mockPrismaService.block.findFirst).not.toHaveBeenCalled();
      expect(mockPrismaService.closeFriend.findUnique).not.toHaveBeenCalled();
    });

    it('requires an accepted follow to view a private account story', async () => {
      mockPrismaService.story.findUnique.mockResolvedValue({
        ...publicStory,
        profile: { privacyLevel: 'PRIVATE' },
      });
      mockPrismaService.follow.findUnique.mockResolvedValueOnce({
        status: 'PENDING',
      });
      await expect(service.view('story-1', 'viewer-1')).rejects.toThrow(
        NotFoundException,
      );
      expect(mockPrismaService.storyView.create).not.toHaveBeenCalled();

      mockPrismaService.follow.findUnique.mockResolvedValueOnce({
        status: 'ACCEPTED',
      });
      mockPrismaService.storyView.findUnique.mockResolvedValue(null);
      mockPrismaService.storyView.create.mockResolvedValue({ id: 'view-1' });

      const result = await service.view('story-1', 'viewer-1');

      expect(result.id).toBe('view-1');
      expect(mockPrismaService.follow.findUnique).toHaveBeenCalledWith({
        where: {
          followerId_followingId: {
            followerId: 'viewer-1',
            followingId: 'author-1',
          },
        },
        select: { status: true },
      });
    });

    it('should create a new view if not exists', async () => {
      mockPrismaService.storyView.findUnique.mockResolvedValue(null);
      mockPrismaService.storyView.create.mockResolvedValue({ id: 'view-1' });

      const result = await service.view('story-1', 'viewer-1');

      expect(result.id).toBe('view-1');
      expect(mockPrismaService.storyView.create).toHaveBeenCalled();
    });

    it('should return existing view if already seen', async () => {
      mockPrismaService.storyView.findUnique.mockResolvedValue({
        id: 'view-1',
      });

      const result = await service.view('story-1', 'viewer-1');

      expect(result.id).toBe('view-1');
      expect(mockPrismaService.storyView.create).not.toHaveBeenCalled();
    });

    describe('once the story has ended', () => {
      beforeEach(() => {
        mockPrismaService.story.findUnique.mockResolvedValue({
          ...publicStory,
          id: 'story-1',
          expiresAt: new Date(Date.now() - 1000),
        });
        mockPrismaService.storyView.create.mockResolvedValue({ id: 'view-1' });
        mockPrismaService.storyView.findUnique.mockResolvedValue(null);
      });

      it('takes no view or reaction, and tells no reaction, but to its author', async () => {
        mockPrismaService.storyReaction.findMany.mockClear();
        for (const tried of [
          () => service.view('story-1', 'viewer-1'),
          () => service.addReaction('story-1', 'viewer-1', '🔥'),
          () => service.getReactions('story-1', 'viewer-1'),
        ]) {
          await expect(tried()).rejects.toThrow(NotFoundException);
        }
        expect(mockPrismaService.storyView.create).not.toHaveBeenCalled();
        expect(mockPrismaService.storyReaction.findMany).not.toHaveBeenCalled();

        mockPrismaService.storyReaction.findMany.mockResolvedValue([]);
        await expect(
          service.getReactions('story-1', 'author-1'),
        ).resolves.toMatchObject({ data: [] });
      });

      it('takes them while a highlight of its author holds it', async () => {
        mockPrismaService.highlightStory.findMany.mockResolvedValueOnce([
          { storyId: 'story-1', highlight: { profileId: 'author-1' } },
        ]);

        await expect(service.view('story-1', 'viewer-1')).resolves.toEqual({
          id: 'view-1',
        });
      });
    });
  });

  describe('delete', () => {
    const story = {
      id: 'story-1',
      profileId: 'user-1',
      url: 'https://cdn.example.com/s.jpg',
      standardUrl: 'https://cdn.example.com/s-std.jpg',
      thumbnailUrl: 'https://cdn.example.com/s-th.jpg',
      overlayUrl: 'https://cdn.example.com/s-layer.png',
    };

    const txFor = (held: unknown[]) => ({
      $queryRaw: vi.fn().mockResolvedValue(held),
      story: { update: vi.fn().mockResolvedValue(story) },
    });

    it("moves the story to Recently deleted and makes its files the author's only, in one transaction", async () => {
      const tx = txFor([{ profileId: 'user-1', deletedAt: null }]);
      mockPrismaService.$transaction.mockImplementationOnce((cb) => cb(tx));

      await service.delete('story-1');

      expect(tx.story.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'story-1' },
          data: { deletedAt: expect.any(Date) },
        }),
      );
      expect(mockPrismaService.story.delete).not.toHaveBeenCalled();
      expect(
        (mockPrismaService.$transaction.mock.calls.at(-1) as unknown[])[1],
      ).toEqual(DELETION_TRANSACTION);
      // A layer not yet joined goes with the story.
      expect(mockStoredFiles.detachDeleted).toHaveBeenCalledWith(
        'user-1',
        [
          'https://cdn.example.com/s.jpg',
          'https://cdn.example.com/s-std.jpg',
          'https://cdn.example.com/s-th.jpg',
          'https://cdn.example.com/s-layer.png',
        ],
        tx,
      );
      expect(mockUploadsService.releaseContentFiles).not.toHaveBeenCalled();
      expect(mockUploadsService.deleteFile).not.toHaveBeenCalled();
    });

    it('fails, and so keeps the story shown, when its files cannot be marked', async () => {
      const tx = txFor([{ profileId: 'user-1', deletedAt: null }]);
      mockPrismaService.$transaction.mockImplementationOnce((cb) => cb(tx));
      mockStoredFiles.detachDeleted.mockRejectedValueOnce(new Error('db down'));

      await expect(service.delete('story-1')).rejects.toThrow('db down');
    });

    it('answers not found for a story that is missing or already deleted', async () => {
      for (const held of [
        [],
        [{ profileId: 'user-1', deletedAt: new Date() }],
      ]) {
        const tx = txFor(held);
        mockPrismaService.$transaction.mockImplementationOnce((cb) => cb(tx));
        await expect(service.delete('story-1')).rejects.toThrow(
          NotFoundException,
        );
        expect(tx.story.update).not.toHaveBeenCalled();
      }
    });
  });

  describe('findByUser', () => {
    it('should return empty if user not found', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValue(null);
      const result = await service.findByUser('unknown', 'viewer-1');
      expect(result).toEqual([]);
    });

    it('should return stories for public user', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'u1',
        username: 'user1',
        privacyLevel: 'PUBLIC',
        user: {},
      });
      mockPrismaService.story.findMany.mockResolvedValue([
        { id: 's1', views: [] },
      ]);

      const result = await service.findByUser('user1', 'viewer-1');
      expect(result).toHaveLength(1);
    });

    it('leaves out what is still to be published, and what is for close friends from others', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'u1',
        username: 'user1',
        privacyLevel: 'PUBLIC',
      });
      mockPrismaService.story.findMany.mockResolvedValue([]);
      const asked = async (viewer: string, isCloseFriend: boolean) => {
        mockPrismaService.closeFriend.findUnique.mockResolvedValue(
          isCloseFriend ? { id: 'cf' } : null,
        );
        await service.findByUser('user1', viewer);
        return mockPrismaService.story.findMany.mock.calls.at(-1)?.[0].where;
      };

      const other = await asked('viewer-1', false);
      expect(other).toMatchObject({
        scheduledStatus: 'PUBLISHED',
        isCloseFriendsOnly: false,
      });
      for (const where of [
        await asked('viewer-1', true),
        await asked('u1', false),
      ]) {
        expect(where.scheduledStatus).toBe('PUBLISHED');
        expect(where).not.toHaveProperty('isCloseFriendsOnly');
      }
    });

    it('should return empty for private user if not following', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'u1',
        username: 'user1',
        privacyLevel: 'PRIVATE',
        user: {},
      });
      mockPrismaService.follow.findUnique.mockResolvedValue(null);

      const result = await service.findByUser('user1', 'u2');
      expect(result).toEqual([]);
    });
  });

  describe('getArchive', () => {
    it('should return all stories for the user', async () => {
      mockPrismaService.story.findMany.mockResolvedValue([
        { id: 's1' },
        { id: 's2' },
      ]);
      const result = await service.getArchive('u1');
      expect(result).toHaveLength(2);
      // What moderation removed is kept six months, not in the archive.
      expect(mockPrismaService.story.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: {
            profileId: 'u1',
            moderationStatus: { not: 'REMOVED' },
            deletedAt: null,
          },
        }),
      );
    });
  });

  describe('getViews', () => {
    it('should return public-safe viewer profiles, never the raw User record', async () => {
      mockPrismaService.storyView.findMany.mockResolvedValue([
        {
          id: 'sv1',
          createdAt: new Date('2026-01-01'),
          viewer: {
            id: 'profile-1',
            username: 'alice',
            fullName: 'Alice A',
            avatar: 'a.jpg',
            standardUrl: null,
            thumbnailUrl: null,
            verificationLevel: 'BASIC',
            accountType: 'PERSONAL',
          },
        },
      ]);
      const result = await service.getViews('s1');
      expect(result.data).toHaveLength(1);
      expect(result.data[0].id).toBe('profile-1');
      expect(result.data[0].profile.username).toBe('alice');
      expect(result.data[0].verificationLevel).toBe('BASIC');
      expect(result.data[0]).not.toHaveProperty('password');
      expect(result.data[0].profile).not.toHaveProperty('user');
      expect(result.nextCursor).toBeUndefined();
      expect(mockPrismaService.storyView.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          include: {
            viewer: {
              select: expect.objectContaining({
                id: true,
                username: true,
                verificationLevel: true,
                accountType: true,
              }),
            },
          },
        }),
      );
    });

    it('should decode an opaque cursor into a keyset WHERE clause without any DB lookup, and cap the limit at 100', async () => {
      mockPrismaService.storyView.findMany.mockResolvedValue([]);
      const cursor = encodeKeysetCursor({
        createdAt: new Date('2026-01-05'),
        id: 'sv5',
      });

      await service.getViews('s1', cursor, 500);

      expect(mockPrismaService.storyView.findUnique).not.toHaveBeenCalled();
      expect(mockPrismaService.storyView.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          take: 101,
          where: expect.objectContaining({
            storyId: 's1',
            OR: [
              { createdAt: { lt: new Date('2026-01-05') } },
              { createdAt: new Date('2026-01-05'), id: { lt: 'sv5' } },
            ],
          }),
        }),
      );
    });

    it('should degrade to the first page for a malformed or stale cursor', async () => {
      mockPrismaService.storyView.findMany.mockResolvedValue([]);

      await service.getViews('s1', 'stale-cursor');

      expect(mockPrismaService.storyView.findUnique).not.toHaveBeenCalled();
      expect(mockPrismaService.storyView.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { storyId: 's1' } }),
      );
    });
  });

  describe('addReaction', () => {
    beforeEach(() => {
      mockPrismaService.story.findUnique.mockResolvedValue({
        profileId: 'author-1',
        expiresAt: new Date(Date.now() + 3_600_000),
        isCloseFriendsOnly: false,
        profile: { privacyLevel: 'PUBLIC' },
      });
    });

    it('should create new reaction', async () => {
      mockPrismaService.storyReaction.findUnique.mockResolvedValue(null);
      mockPrismaService.storyReaction.create.mockResolvedValue({ id: 'r1' });
      const result = await service.addReaction('s1', 'u1', '👍');
      expect(result.id).toBe('r1');
    });

    it('should update existing reaction', async () => {
      mockPrismaService.storyReaction.findUnique.mockResolvedValue({
        id: 'r1',
      });
      mockPrismaService.storyReaction.update.mockResolvedValue({
        id: 'r1',
        reaction: '🔥',
      });
      await service.addReaction('s1', 'u1', '🔥');
      expect(mockPrismaService.storyReaction.update).toHaveBeenCalled();
    });
  });

  describe('getReactions', () => {
    beforeEach(() => {
      mockPrismaService.story.findUnique.mockResolvedValue({
        profileId: 'author-1',
        expiresAt: new Date(Date.now() + 3_600_000),
        isCloseFriendsOnly: false,
        profile: { privacyLevel: 'PUBLIC' },
      });
      mockPrismaService.block.findFirst.mockResolvedValue(null);
      mockPrismaService.story.count.mockResolvedValue(1);
    });

    it('answers not found to another viewer for a story that is scheduled or taken down', async () => {
      mockPrismaService.storyReaction.findMany.mockClear();
      mockPrismaService.story.count.mockResolvedValueOnce(0);

      await expect(service.getReactions('s1', 'viewer-1')).rejects.toThrow(
        NotFoundException,
      );

      expect(mockPrismaService.story.count).toHaveBeenLastCalledWith({
        where: {
          id: 's1',
          moderationStatus: { in: ['VISIBLE', 'FLAGGED'] },
          deletedAt: null,
          scheduledStatus: 'PUBLISHED',
        },
      });
      expect(mockPrismaService.storyReaction.findMany).not.toHaveBeenCalled();
    });

    it('gives the author every reaction and another viewer only their own', async () => {
      mockPrismaService.storyReaction.findMany.mockResolvedValue([]);

      await service.getReactions('s1', 'author-1');
      expect(
        mockPrismaService.storyReaction.findMany.mock.lastCall?.[0].where,
      ).toEqual({ storyId: 's1' });

      await service.getReactions('s1', 'viewer-1');
      expect(
        mockPrismaService.storyReaction.findMany.mock.lastCall?.[0].where,
      ).toEqual({ storyId: 's1', profileId: 'viewer-1' });
    });

    it('answers not found, and reads no reaction, for a story the viewer cannot see', async () => {
      mockPrismaService.storyReaction.findMany.mockClear();
      mockPrismaService.block.findFirst.mockResolvedValueOnce({ id: 'b1' });

      await expect(service.getReactions('s1', 'viewer-1')).rejects.toThrow(
        NotFoundException,
      );

      expect(mockPrismaService.storyReaction.findMany).not.toHaveBeenCalled();
    });

    it('should return reactions with public-safe reactor profiles, never the raw User record', async () => {
      mockPrismaService.storyReaction.findMany.mockResolvedValue([
        {
          id: 'r1',
          profileId: 'profile-1',
          reaction: '❤️',
          profile: {
            id: 'profile-1',
            username: 'alice',
            fullName: 'Alice A',
            avatar: 'a.jpg',
            standardUrl: null,
            thumbnailUrl: null,
            verificationLevel: 'BASIC',
            accountType: 'PERSONAL',
          },
        },
      ]);
      const result = await service.getReactions('s1', 'author-1');
      expect(result.data).toHaveLength(1);
      expect(result.data[0].profile.username).toBe('alice');
      expect(result.data[0].profile).not.toHaveProperty('user');
      expect(result.data[0].profile).not.toHaveProperty('password');
      expect(result.nextCursor).toBeUndefined();
      expect(mockPrismaService.storyReaction.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          include: {
            profile: {
              select: expect.objectContaining({
                id: true,
                username: true,
                verificationLevel: true,
                accountType: true,
              }),
            },
          },
        }),
      );
    });

    it('should decode an opaque cursor into a keyset WHERE clause without any DB lookup', async () => {
      mockPrismaService.storyReaction.findMany.mockResolvedValue([]);
      const cursor = encodeKeysetCursor({
        createdAt: new Date('2026-01-05'),
        id: 'r5',
      });

      await service.getReactions('s1', 'author-1', cursor);

      expect(mockPrismaService.storyReaction.findUnique).not.toHaveBeenCalled();
      expect(mockPrismaService.storyReaction.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            storyId: 's1',
            OR: [
              { createdAt: { lt: new Date('2026-01-05') } },
              { createdAt: new Date('2026-01-05'), id: { lt: 'r5' } },
            ],
          }),
        }),
      );
    });

    it('should degrade to the first page for a malformed or stale cursor', async () => {
      mockPrismaService.storyReaction.findMany.mockResolvedValue([]);

      await service.getReactions('s1', 'author-1', 'stale-cursor');

      expect(mockPrismaService.storyReaction.findUnique).not.toHaveBeenCalled();
      expect(mockPrismaService.storyReaction.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { storyId: 's1' } }),
      );
    });
  });
});
