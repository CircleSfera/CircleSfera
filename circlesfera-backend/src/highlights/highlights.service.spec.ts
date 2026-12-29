import { Test, type TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppException } from '../common/errors/app.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StoredFilesService } from '../uploads/services/stored-files.service.js';
import { HighlightsService } from './highlights.service.js';

// Every file in these tests is the sending Profile's own unless a test says so.
const mockStoredFiles = {
  asStored: vi.fn((address: string) =>
    address.replace('https://app.example', ''),
  ),
  assertOwnedBy: vi.fn().mockResolvedValue(undefined),
  record: vi.fn().mockResolvedValue(undefined),
};

describe('HighlightsService', () => {
  let service: HighlightsService;

  const mockPrismaService = {
    user: { findMany: vi.fn().mockResolvedValue([]) },
    highlight: {
      create: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    block: { findFirst: vi.fn().mockResolvedValue(null) },
    profile: {
      findUnique: vi.fn().mockResolvedValue({
        privacyLevel: 'PUBLIC',
        user: {},
      }),
    },
    // Every story named is the sending Profile's own unless a test says so.
    story: {
      findMany: vi.fn(async ({ where }) =>
        where.id.in.map((id: string) => ({ id })),
      ),
    },
    follow: { findUnique: vi.fn().mockResolvedValue(null) },
    closeFriend: { findUnique: vi.fn().mockResolvedValue(null) },
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HighlightsService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: StoredFilesService, useValue: mockStoredFiles },
      ],
    }).compile();

    service = module.get<HighlightsService>(HighlightsService);
    vi.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    it("refuses another Profile's stored file as its cover", async () => {
      mockStoredFiles.assertOwnedBy.mockRejectedValueOnce(
        new Error('FILE_NOT_OWNED'),
      );

      await expect(
        service.create('user-1', {
          title: 't',
          coverUrl: '/uploads/x.jpg',
          storyIds: [],
        }),
      ).rejects.toThrow('FILE_NOT_OWNED');
      expect(mockStoredFiles.assertOwnedBy).toHaveBeenCalledWith('user-1', [
        '/uploads/x.jpg',
      ]);
      expect(mockPrismaService.highlight.create).not.toHaveBeenCalled();
    });

    it('takes a cover written with this server’s host as the file it is: checked and saved without it', async () => {
      const coverUrl = 'https://app.example/uploads/x.jpg';
      await service.create('user-1', { title: 't', coverUrl, storyIds: [] });
      mockPrismaService.highlight.findFirst.mockResolvedValue({
        id: 'hl-1',
        coverUrl: null,
      });
      await service.update('hl-1', 'user-1', { coverUrl });

      expect(mockStoredFiles.assertOwnedBy.mock.calls).toEqual([
        ['user-1', ['/uploads/x.jpg']],
        ['user-1', ['/uploads/x.jpg']],
      ]);
      for (const save of ['create', 'update'] as const) {
        expect(
          mockPrismaService.highlight[save].mock.lastCall?.[0].data.coverUrl,
        ).toBe('/uploads/x.jpg');
      }
    });

    it("takes the Profile's own stories only, each once", async () => {
      mockPrismaService.story.findMany.mockResolvedValueOnce([]);
      await expect(
        service.create('user-1', { title: 't', storyIds: ['own', 'other'] }),
      ).rejects.toMatchObject({ errorCode: 'STORY_NOT_FOUND' });
      expect(mockPrismaService.highlight.create).not.toHaveBeenCalled();
      expect(mockPrismaService.story.findMany).toHaveBeenLastCalledWith({
        where: {
          id: { in: ['own', 'other'] },
          profileId: 'user-1',
          moderationStatus: { not: 'REMOVED' },
          deletedAt: null,
        },
        select: { id: true },
      });

      mockPrismaService.story.findMany.mockResolvedValueOnce([{ id: 'own' }]);
      await service.create('user-1', {
        title: 't',
        storyIds: ['own', 'other', 'own'],
      });
      expect(
        mockPrismaService.highlight.create.mock.lastCall?.[0].data.stories,
      ).toEqual({ create: [{ story: { connect: { id: 'own' } } }] });
    });

    it('should create a story highlight', async () => {
      const dto = {
        title: 'Summer 2026',
        coverUrl: 'https://cdn.example.com/cover.jpg',
        storyIds: ['story-1', 'story-2'],
      };

      mockPrismaService.highlight.create.mockResolvedValue({
        id: 'hl-1',
        userId: 'user-1',
        ...dto,
      });

      const result = await service.create('user-1', dto);
      expect(mockPrismaService.highlight.create).toHaveBeenCalled();
      expect(result).toHaveProperty('id', 'hl-1');
    });
  });

  describe('findAll', () => {
    const highlight = {
      id: 'hl-1',
      title: 'Summer 2026',
      stories: [
        { story: { id: 's-public', isCloseFriendsOnly: false } },
        { story: { id: 's-cf', isCloseFriendsOnly: true } },
      ],
    };

    it("shows the Profile's own stories, and those hidden or to be published to it only", async () => {
      mockPrismaService.highlight.findMany.mockResolvedValue([]);
      const asked = async (viewer: string) => {
        await service.findAll('owner', viewer);
        return mockPrismaService.highlight.findMany.mock.lastCall?.[0].include
          .stories.where.story;
      };

      expect(await asked('viewer')).toEqual({
        profileId: 'owner',
        deletedAt: null,
        moderationStatus: { in: ['VISIBLE', 'FLAGGED'] },
        scheduledStatus: 'PUBLISHED',
      });
      expect(await asked('owner')).toEqual({
        profileId: 'owner',
        deletedAt: null,
        moderationStatus: { not: 'REMOVED' },
      });
    });

    it('should return user highlights', async () => {
      mockPrismaService.highlight.findMany.mockResolvedValue([highlight]);

      const highlights = await service.findAll('user-1', 'viewer');
      expect(highlights).toHaveLength(1);
    });

    it('shows close-friends stories only to the owner and close friends', async () => {
      mockPrismaService.highlight.findMany.mockResolvedValue([highlight]);

      const [asStranger] = await service.findAll('owner', 'viewer');
      expect(asStranger.stories.map((s) => s.story.id)).toEqual(['s-public']);

      mockPrismaService.closeFriend.findUnique.mockResolvedValueOnce({
        id: 'cf-1',
      });
      const [asCloseFriend] = await service.findAll('owner', 'viewer');
      expect(asCloseFriend.stories).toHaveLength(2);

      const [asOwner] = await service.findAll('owner', 'owner');
      expect(asOwner.stories).toHaveLength(2);
    });

    it('leaves out for others a highlight with no story for them, and keeps it for its owner', async () => {
      mockPrismaService.highlight.findMany.mockResolvedValue([
        { id: 'hl-empty', stories: [] },
        { id: 'hl-cf', stories: [highlight.stories[1]] },
        highlight,
      ]);
      const ids = async (viewer: string) =>
        (await service.findAll('owner', viewer)).map((h) => h.id);

      expect(await ids('viewer')).toEqual(['hl-1']);
      expect(await ids('owner')).toEqual(['hl-empty', 'hl-cf', 'hl-1']);
    });

    it('returns nothing across a block, in either direction', async () => {
      mockPrismaService.block.findFirst.mockResolvedValueOnce({ id: 'b1' });

      await expect(service.findAll('owner', 'viewer')).resolves.toEqual([]);
      expect(mockPrismaService.highlight.findMany).not.toHaveBeenCalled();
    });

    it('returns nothing for a private account the viewer does not follow', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValueOnce({
        privacyLevel: 'PRIVATE',
        user: {},
      });

      await expect(service.findAll('owner', 'viewer')).resolves.toEqual([]);
    });
  });

  describe('findOne', () => {
    it('should throw NotFoundException if highlight does not exist', async () => {
      mockPrismaService.highlight.findUnique.mockResolvedValue(null);

      await expect(service.findOne('invalid-id', 'viewer')).rejects.toThrow(
        AppException,
      );
    });

    it('should return highlight if exists', async () => {
      mockPrismaService.highlight.findUnique.mockResolvedValue({
        id: 'hl-1',
        title: 'Travel',
        profileId: 'owner',
        stories: [{ story: { id: 's-public', isCloseFriendsOnly: false } }],
      });

      const result = await service.findOne('hl-1', 'viewer');
      expect(result).toHaveProperty('id', 'hl-1');
    });

    it('answers NotFound to others for a highlight with no story for them, and shows it to its owner', async () => {
      mockPrismaService.highlight.findUnique.mockResolvedValue({
        id: 'hl-1',
        profileId: 'owner',
        stories: [{ story: { id: 's-cf', isCloseFriendsOnly: true } }],
      });
      await expect(service.findOne('hl-1', 'viewer')).rejects.toMatchObject({
        errorCode: 'HIGHLIGHT_NOT_FOUND',
      });

      mockPrismaService.highlight.findUnique.mockResolvedValue({
        id: 'hl-1',
        profileId: 'owner',
        stories: [],
      });
      await expect(service.findOne('hl-1', 'owner')).resolves.toHaveProperty(
        'stories',
        [],
      );
    });

    it('shows close-friends stories only to the owner and close friends', async () => {
      mockPrismaService.highlight.findUnique.mockResolvedValue({
        id: 'hl-1',
        profileId: 'owner',
        stories: [
          { story: { id: 's-public', isCloseFriendsOnly: false } },
          { story: { id: 's-cf', isCloseFriendsOnly: true } },
        ],
      });

      const asStranger = await service.findOne('hl-1', 'viewer');
      expect(asStranger.stories.map((hs) => hs.story.id)).toEqual(['s-public']);

      const asOwner = await service.findOne('hl-1', 'owner');
      expect(asOwner.stories).toHaveLength(2);

      mockPrismaService.closeFriend.findUnique.mockResolvedValueOnce({
        id: 'cf-1',
      });
      const asCloseFriend = await service.findOne('hl-1', 'viewer');
      expect(asCloseFriend.stories).toHaveLength(2);
    });

    it("shows the Profile's own stories, and those hidden or to be published to it only", async () => {
      mockPrismaService.highlight.findUnique.mockResolvedValue({
        id: 'hl-1',
        profileId: 'owner',
        stories: [{ story: { id: 's-public', isCloseFriendsOnly: false } }],
      });
      const asked = async (viewer: string) => {
        await service.findOne('hl-1', viewer);
        return mockPrismaService.highlight.findUnique.mock.lastCall?.[0].include
          .stories.where.story;
      };

      expect(await asked('viewer')).toMatchObject({
        profileId: 'owner',
        moderationStatus: { in: ['VISIBLE', 'FLAGGED'] },
        scheduledStatus: 'PUBLISHED',
      });
      expect(await asked('owner')).not.toHaveProperty('scheduledStatus');
    });

    it('answers NotFound to a blocked viewer, never Forbidden', async () => {
      mockPrismaService.highlight.findUnique.mockResolvedValue({
        id: 'hl-1',
        profileId: 'owner',
        stories: [],
      });
      mockPrismaService.block.findFirst.mockResolvedValueOnce({ id: 'b1' });

      await expect(service.findOne('hl-1', 'viewer')).rejects.toThrow(
        AppException,
      );
    });
  });

  describe('update', () => {
    it('checks only a new cover: the one it has is sent back as it is', async () => {
      mockPrismaService.highlight.findFirst.mockResolvedValue({
        id: 'hl-1',
        profileId: 'user-1',
        coverUrl: '/uploads/kept.jpg',
      });
      mockPrismaService.highlight.update.mockResolvedValue({ id: 'hl-1' });

      await service.update('hl-1', 'user-1', { coverUrl: '/uploads/kept.jpg' });
      expect(mockStoredFiles.assertOwnedBy).not.toHaveBeenCalled();

      mockStoredFiles.assertOwnedBy.mockRejectedValueOnce(
        new Error('FILE_NOT_OWNED'),
      );
      await expect(
        service.update('hl-1', 'user-1', { coverUrl: '/uploads/new.jpg' }),
      ).rejects.toThrow('FILE_NOT_OWNED');
    });

    it('should throw NotFoundException if highlight not found or permission denied', async () => {
      mockPrismaService.highlight.findFirst.mockResolvedValue(null);

      await expect(
        service.update('hl-none', 'user-1', { title: 'New' }),
      ).rejects.toThrow(AppException);
    });

    it('can be left with no stories', async () => {
      mockPrismaService.highlight.findFirst.mockResolvedValue({
        id: 'hl-1',
        profileId: 'user-1',
      });

      await service.update('hl-1', 'user-1', { storyIds: [] });

      expect(
        mockPrismaService.highlight.update.mock.lastCall?.[0].data.stories,
      ).toEqual({ deleteMany: {}, create: [] });
    });

    it("refuses another Profile's story", async () => {
      mockPrismaService.highlight.findFirst.mockResolvedValue({
        id: 'hl-1',
        profileId: 'user-1',
      });
      mockPrismaService.story.findMany.mockResolvedValueOnce([]);

      await expect(
        service.update('hl-1', 'user-1', { storyIds: ['other'] }),
      ).rejects.toMatchObject({ errorCode: 'STORY_NOT_FOUND' });
      expect(mockPrismaService.highlight.update).not.toHaveBeenCalled();
    });

    it('should update highlight with new stories when storyIds provided', async () => {
      mockPrismaService.highlight.findFirst.mockResolvedValue({
        id: 'hl-1',
        profileId: 'user-1',
      });
      mockPrismaService.highlight.update.mockResolvedValue({
        id: 'hl-1',
        title: 'Updated Highlight',
        coverUrl: 'https://cdn.example.com/new-cover.jpg',
      });

      const result = await service.update('hl-1', 'user-1', {
        title: 'Updated Highlight',
        coverUrl: 'https://cdn.example.com/new-cover.jpg',
        storyIds: ['story-1', 'story-2'],
      });

      expect(mockPrismaService.highlight.update).toHaveBeenCalledWith({
        where: { id: 'hl-1' },
        data: {
          title: 'Updated Highlight',
          coverUrl: 'https://cdn.example.com/new-cover.jpg',
          stories: {
            deleteMany: {},
            create: [
              { story: { connect: { id: 'story-1' } } },
              { story: { connect: { id: 'story-2' } } },
            ],
          },
        },
        include: {
          stories: {
            where: {
              story: {
                moderationStatus: { not: 'REMOVED' },
                deletedAt: null,
                profileId: 'user-1',
              },
            },
            include: {
              story: true,
            },
          },
        },
      });
      expect(result).toHaveProperty('id', 'hl-1');
    });

    it('should update highlight without altering stories when storyIds not provided', async () => {
      mockPrismaService.highlight.findFirst.mockResolvedValue({
        id: 'hl-1',
        profileId: 'user-1',
      });
      mockPrismaService.highlight.update.mockResolvedValue({
        id: 'hl-1',
        title: 'Only Title',
      });

      const result = await service.update('hl-1', 'user-1', {
        title: 'Only Title',
      });

      expect(mockPrismaService.highlight.update).toHaveBeenCalledWith({
        where: { id: 'hl-1' },
        data: {
          title: 'Only Title',
          coverUrl: undefined,
        },
        include: {
          stories: {
            where: {
              story: {
                moderationStatus: { not: 'REMOVED' },
                deletedAt: null,
                profileId: 'user-1',
              },
            },
            include: {
              story: true,
            },
          },
        },
      });
      expect(result).toHaveProperty('id', 'hl-1');
    });
  });

  describe('remove', () => {
    it('should throw NotFoundException if highlight does not exist or user does not own it', async () => {
      mockPrismaService.highlight.findFirst.mockResolvedValue(null);

      await expect(service.remove('hl-1', 'other-user')).rejects.toThrow(
        AppException,
      );
    });

    it('should delete highlight if user owns it', async () => {
      mockPrismaService.highlight.findFirst.mockResolvedValue({
        id: 'hl-1',
        userId: 'user-1',
      });
      mockPrismaService.highlight.delete.mockResolvedValue({ id: 'hl-1' });

      const result = await service.remove('hl-1', 'user-1');
      expect(mockPrismaService.highlight.delete).toHaveBeenCalledWith({
        where: { id: 'hl-1' },
      });
      expect(result).toEqual({ id: 'hl-1' });
    });
  });
});
