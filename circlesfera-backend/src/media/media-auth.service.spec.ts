import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../prisma/prisma.service.js';
import { ROLE_ACTIONS } from '../team/profile-actions.js';
import { StoredFilesService } from '../uploads/services/stored-files.service.js';
import { MediaAuthService } from './media-auth.service.js';
import { MediaStaffAccess } from './media-staff-access.js';
import { MediaUsesService } from './media-uses.service.js';
import { MediaViewerAccess } from './media-viewer-access.js';
import { canonicalUploadPath, loggableUploadUri } from './upload-path.js';

// No file is detached unless a test says so.
const mockStoredFiles = {
  areReadableBy: vi.fn().mockResolvedValue(true),
};

// When a story that is still being shown ends.
const LATER = new Date(Date.now() + 3_600_000);

// The file's own rules, for a request that already has a session (the
// controller refuses every other): a viewer of null is a staff session with
// no person's session.
describe('MediaAuthService', () => {
  let service: MediaAuthService;

  const mockPrismaService = {
    postMedia: {
      findMany: vi.fn(),
    },
    story: {
      findMany: vi.fn(),
    },
    message: {
      findMany: vi.fn(),
    },
    participant: {
      findFirst: vi.fn(),
    },
    comment: {
      findMany: vi.fn(),
    },
    collection: {
      findMany: vi.fn(),
    },
    editProject: {
      findMany: vi.fn(),
    },
    audio: {
      findMany: vi.fn(),
    },
    liveStream: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
    report: {
      findFirst: vi.fn(),
    },
    conversation: {
      findMany: vi.fn(),
    },
    // The clips studio drafts keep in their state.
    $queryRaw: vi.fn(),
    storedFile: {
      findFirst: vi.fn(),
    },
    block: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    profile: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
    highlight: {
      findMany: vi.fn(),
    },
    // Which highlights hold an ended story: none unless a test says so.
    highlightStory: {
      findMany: vi.fn(),
    },
    user: {
      findMany: vi.fn(),
    },
    follow: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
    closeFriend: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
  };

  // A row of content a test gives without an address names the file the
  // service looks for: what the test is about is the rest of the row.
  type Query = {
    where: { OR?: Array<Record<string, { contains?: string }>> };
  };
  const namingWhatIsAsked = (table: {
    findMany: (query: Query) => Promise<object[]>;
  }) => ({
    ...table,
    findMany: async (query: Query) => {
      const rows = await table.findMany(query);
      const [column, sought] = Object.entries(query.where.OR?.[0] ?? {})[0] ?? [
        '',
      ];
      const name = sought?.contains;
      if (!name) return rows;
      const address = `/uploads/${name}${name.endsWith('/') ? 'master.m3u8' : ''}`;
      return rows.map((row) =>
        Object.keys(row).some((key) => /url$/i.test(key))
          ? row
          : { ...row, [column]: address },
      );
    },
  });

  beforeEach(async () => {
    vi.clearAllMocks();

    // Every isAccessAllowed call runs all 5 content-table lookups in
    // parallel; default them all to "no match" so a test only needs to
    // stub the one table it's exercising.
    mockPrismaService.postMedia.findMany.mockResolvedValue([]);
    mockPrismaService.story.findMany.mockResolvedValue([]);
    mockPrismaService.message.findMany.mockResolvedValue([]);
    mockPrismaService.comment.findMany.mockResolvedValue([]);
    mockPrismaService.editProject.findMany.mockResolvedValue([]);
    mockPrismaService.audio.findMany.mockResolvedValue([]);
    mockPrismaService.collection.findMany.mockResolvedValue([]);
    mockPrismaService.liveStream.findMany.mockResolvedValue([]);
    mockPrismaService.conversation.findMany.mockResolvedValue([]);
    mockPrismaService.$queryRaw.mockResolvedValue([]);
    mockPrismaService.storedFile.findFirst.mockResolvedValue(null);
    mockPrismaService.highlight.findMany.mockResolvedValue([]);
    mockPrismaService.block.findMany.mockResolvedValue([]);
    mockPrismaService.highlightStory.findMany.mockResolvedValue([]);
    mockPrismaService.block.findFirst.mockResolvedValue(null);
    mockPrismaService.profile.findMany.mockResolvedValue([]);
    mockPrismaService.user.findMany.mockResolvedValue([]);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MediaAuthService,
        MediaUsesService,
        MediaViewerAccess,
        MediaStaffAccess,
        {
          provide: PrismaService,
          useValue: {
            ...mockPrismaService,
            postMedia: namingWhatIsAsked(mockPrismaService.postMedia),
            story: namingWhatIsAsked(mockPrismaService.story),
            message: namingWhatIsAsked(mockPrismaService.message),
            comment: namingWhatIsAsked(mockPrismaService.comment),
            collection: namingWhatIsAsked(mockPrismaService.collection),
            editProject: namingWhatIsAsked(mockPrismaService.editProject),
            liveStream: namingWhatIsAsked(mockPrismaService.liveStream),
          },
        },
        { provide: StoredFilesService, useValue: mockStoredFiles },
        {
          provide: ConfigService,
          useValue: new Map([
            ['CORS_ORIGIN', 'https://app.example'],
            ['BACKEND_URL', 'https://api.example/api/v1'],
          ]),
        },
      ],
    }).compile();

    service = module.get<MediaAuthService>(MediaAuthService);
  });

  describe('Path normalization', () => {
    it('blocks direct static access to GDPR export artifacts', async () => {
      expect(
        await service.isAccessAllowed(
          '/uploads/exports/archive.zip',
          'user-1',
          'profile-1',
        ),
      ).toBe(false);
      expect(
        await service.isAccessAllowed(
          'exports/archive.zip',
          'user-1',
          'profile-1',
        ),
      ).toBe(false);
      expect(
        await service.isAccessAllowed(
          '/uploads/exports/sub/archive.zip',
          null,
          null,
        ),
      ).toBe(false);
      expect(mockPrismaService.postMedia.findMany).not.toHaveBeenCalled();
    });

    it.each([
      ['a dot segment', '/uploads/./3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.jpg'],
      [
        'an encoded dot segment',
        '/uploads/%2e/3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.jpg',
      ],
      [
        'an encoded upper-case dot',
        '/uploads/%2E/3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.jpg',
      ],
      ['a double slash', '/uploads//3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.jpg'],
      [
        'an encoded slash pair',
        '/uploads/%2F3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.jpg',
      ],
      [
        'a dot inside a folder',
        '/uploads/3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d/./master.m3u8',
      ],
      [
        'a trailing slash',
        '/uploads/3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.jpg/',
      ],
      ['a backslash', '/uploads/.\\3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.jpg'],
    ])(
      'refuses a path with %s, which Nginx would resolve to a protected file the rows hold under its canonical address',
      async (_kind, uploadPath) => {
        await expect(
          service.isAccessAllowed(uploadPath, null, null),
        ).resolves.toBe(false);
        expect(mockPrismaService.postMedia.findMany).not.toHaveBeenCalled();
      },
    );

    it("gives a segment of a video's stream folder the access of the post that holds the video", async () => {
      const V = '3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d';
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        {
          postId: 'post-1',
          post: {
            profileId: 'author-1',
            visibility: 'PRIVATE',
          },
        },
      ]);

      await expect(
        service.isAccessAllowed(`/uploads/${V}/720p_003.ts`, null, null),
      ).resolves.toBe(false);
      // No row names a segment: the folder and the video file are looked up.
      expect(mockPrismaService.postMedia.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            OR: [
              { url: { contains: `${V}/` } },
              { url: { contains: `${V}.` } },
              { standardUrl: { contains: `${V}/` } },
              { standardUrl: { contains: `${V}.` } },
              { thumbnailUrl: { contains: `${V}/` } },
              { thumbnailUrl: { contains: `${V}.` } },
            ],
          },
        }),
      );
    });

    it('keeps looking up a file in an ordinary folder by its own path', async () => {
      await service.isAccessAllowed('/uploads/avatars/user.png', null, null);
      expect(mockPrismaService.postMedia.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            OR: [
              { url: { contains: 'avatars/user.png' } },
              { standardUrl: { contains: 'avatars/user.png' } },
              { thumbnailUrl: { contains: 'avatars/user.png' } },
            ],
          },
        }),
      );
    });

    it('serves a detached file only to its owner, before any content row is looked up', async () => {
      mockStoredFiles.areReadableBy.mockImplementation(
        async (_keys: string[], viewer: string | null) => viewer === 'owner-1',
      );

      await expect(
        service.isAccessAllowed('/uploads/a.jpg', 'u-2', 'other-2'),
      ).resolves.toBe(false);
      await expect(
        service.isAccessAllowed('/uploads/a.jpg', 'u-1', 'owner-1'),
      ).resolves.toBe(true);
      expect(mockStoredFiles.areReadableBy).toHaveBeenCalledWith(
        ['/uploads/a.jpg'],
        'other-2',
      );
      // The deny wins: a row naming it in another shape cannot reopen it.
      expect(
        mockStoredFiles.areReadableBy.mock.invocationCallOrder[0],
      ).toBeLessThan(
        mockPrismaService.postMedia.findMany.mock.invocationCallOrder[0] ??
          Number.POSITIVE_INFINITY,
      );
      mockStoredFiles.areReadableBy.mockResolvedValue(true);
    });

    it("judges a file of a video's stream folder by the video, by exact keys", async () => {
      mockStoredFiles.areReadableBy.mockResolvedValueOnce(false);

      await expect(
        service.isAccessAllowed('/uploads/v1/master.m3u8', null, null),
      ).resolves.toBe(false);
      expect(mockStoredFiles.areReadableBy).toHaveBeenCalledWith(
        [
          '/uploads/v1.mp4',
          '/uploads/v1.mov',
          '/uploads/v1.webm',
          '/uploads/v1.m4v',
        ],
        null,
      );
      expect(mockPrismaService.postMedia.findMany).not.toHaveBeenCalled();
    });

    it('allows a file no content-owning row matches to any session, one with no Profile included', async () => {
      expect(
        await service.isAccessAllowed('/uploads/avatars/user.png', null, null),
      ).toBe(true);
    });

    it('strips a query string before the DB lookup so it cannot dodge ownership matching', async () => {
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        {
          postId: 'post-1',
          post: {
            profileId: 'author-1',
            visibility: 'PRIVATE',
          },
        },
      ]);
      await service.isAccessAllowed(
        '/uploads/posts/p1.jpg?x=1',
        'stranger-u',
        'stranger-p',
      );
      expect(mockPrismaService.postMedia.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: [
              { url: { contains: 'posts/p1.jpg' } },
              { standardUrl: { contains: 'posts/p1.jpg' } },
              { thumbnailUrl: { contains: 'posts/p1.jpg' } },
            ],
          }),
        }),
      );
    });

    it('percent-decodes the path before the DB lookup', async () => {
      await service.isAccessAllowed('/uploads/posts/p%201.jpg', null, null);
      expect(mockPrismaService.postMedia.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: [
              { url: { contains: 'posts/p 1.jpg' } },
              { standardUrl: { contains: 'posts/p 1.jpg' } },
              { thumbnailUrl: { contains: 'posts/p 1.jpg' } },
            ],
          }),
        }),
      );
    });

    it('denies malformed percent-encoding without touching the database', async () => {
      expect(
        await service.isAccessAllowed('/uploads/posts/%E0.jpg', null, null),
      ).toBe(false);
      expect(mockPrismaService.postMedia.findMany).not.toHaveBeenCalled();
    });

    it.each([
      '/uploads/g/a-grant/3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.jpg',
      '/uploads/%67/a-grant/3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.jpg',
      '/uploads/g',
    ])(
      'refuses %s, an address of the grant form, which only the grant check decides',
      async (uploadPath) => {
        await expect(
          service.isAccessAllowed(uploadPath, 'user-1', 'profile-1'),
        ).resolves.toBe(false);
        await expect(
          service.isPathAllowed('g/a-grant/posts/a.jpg', 'user-1', 'profile-1'),
        ).resolves.toBe(false);
        expect(mockStoredFiles.areReadableBy).not.toHaveBeenCalled();
        expect(mockPrismaService.postMedia.findMany).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['an encoded line break at the end', '/uploads/posts/a.jpg%0A'],
      ['an encoded line break inside', '/uploads/posts/a%0A.jpg'],
      ['an encoded carriage return', '/uploads/posts/a.jpg%0D'],
      ['an encoded NUL', '/uploads/posts/a.jpg%00'],
      ['an encoded DEL', '/uploads/posts/a.jpg%7F'],
      ['a lone surrogate', '/uploads/posts/\ud800.jpg'],
      ['a lone trailing surrogate', '/uploads/posts/a\udc00.jpg'],
    ])(
      'refuses a path with %s, which names no stored file and which Nginx may read as another',
      async (_kind, uploadPath) => {
        await expect(
          service.isAccessAllowed(uploadPath, 'user-1', 'profile-1'),
        ).resolves.toBe(false);
        expect(canonicalUploadPath(uploadPath)).toBeNull();
        expect(mockStoredFiles.areReadableBy).not.toHaveBeenCalled();
        expect(mockPrismaService.postMedia.findMany).not.toHaveBeenCalled();
      },
    );

    it('keeps a name with characters beyond ASCII, a surrogate pair included', () => {
      expect(canonicalUploadPath('/uploads/posts/caf%C3%A9.jpg')).toBe(
        'posts/café.jpg',
      );
      expect(canonicalUploadPath('/uploads/posts/%F0%9F%98%80.jpg')).toBe(
        'posts/😀.jpg',
      );
    });

    it('writes no grant to the log of a refused address', async () => {
      const grant = 'A'.repeat(108);
      const warn = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      try {
        for (const uploadPath of [
          `/uploads/g/${grant}/posts/a.jpg%0A`,
          `/uploads/g/${grant}/posts/%E0.jpg`,
          `/uploads/%67/${grant}/./posts/a.jpg`,
          `/uploads/g%2F${grant}/posts/a.jpg%00`,
          '/uploads/g',
        ]) {
          await service.isAccessAllowed(uploadPath, 'user-1', 'profile-1');
        }
        await service.isPathAllowed(`g/${grant}/posts/a.jpg`, null, null);
        expect(warn).toHaveBeenCalledTimes(6);
        for (const [message] of warn.mock.calls) {
          expect(String(message)).not.toContain(grant);
        }
        expect(loggableUploadUri(`/uploads/g/${grant}/posts/a.jpg`)).toBe(
          '/uploads/g/-/posts/a.jpg',
        );
      } finally {
        warn.mockRestore();
      }
    });

    it('denies a decoded path traversal marker without touching the database', async () => {
      expect(
        await service.isAccessAllowed(
          '/uploads/posts/..%2F..%2Fetc%2Fpasswd',
          'user-1',
          'profile-1',
        ),
      ).toBe(false);
      expect(mockPrismaService.postMedia.findMany).not.toHaveBeenCalled();
    });
  });

  describe('Post media', () => {
    it("keeps a private account's public post for its followers, as the post itself is", async () => {
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        {
          postId: 'post-p',
          post: {
            profileId: 'private-author',
            visibility: 'PUBLIC',
            profile: { privacyLevel: 'PRIVATE' },
          },
        },
      ]);

      await expect(
        service.isAccessAllowed('/uploads/p.jpg', null, null),
      ).resolves.toBe(false);
      mockPrismaService.follow.findFirst.mockResolvedValueOnce(null);
      await expect(
        service.isAccessAllowed('/uploads/p.jpg', 'u-2', 'stranger'),
      ).resolves.toBe(false);
      mockPrismaService.follow.findFirst.mockResolvedValueOnce({ id: 'f-1' });
      await expect(
        service.isAccessAllowed('/uploads/p.jpg', 'u-3', 'follower'),
      ).resolves.toBe(true);
      await expect(
        service.isAccessAllowed('/uploads/p.jpg', 'u-1', 'private-author'),
      ).resolves.toBe(true);
    });

    it('allows public post media to any session, one with no Profile included', async () => {
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        {
          postId: 'post-1',
          post: {
            profileId: 'author-1',
            visibility: 'PUBLIC',
          },
        },
      ]);
      expect(
        await service.isAccessAllowed('/uploads/posts/p1.jpg', null, null),
      ).toBe(true);
    });

    it('denies anonymous access to protected post media', async () => {
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        {
          postId: 'post-1',
          post: {
            profileId: 'author-1',
            visibility: 'FOLLOWERS',
          },
        },
      ]);
      expect(
        await service.isAccessAllowed('/uploads/posts/p1.jpg', null, null),
      ).toBe(false);
    });

    it('allows author to access their own protected content', async () => {
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        {
          postId: 'post-1',
          post: {
            profileId: 'author-1',
            visibility: 'PRIVATE',
          },
        },
      ]);
      expect(
        await service.isAccessAllowed(
          '/uploads/posts/p1.jpg',
          'user-author',
          'author-1',
        ),
      ).toBe(true);
    });

    it('serves a public post that was once priced to any session, as any public post', async () => {
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        {
          postId: 'post-once-priced',
          post: {
            profileId: 'author-1',
            visibility: 'PUBLIC',
          },
        },
      ]);

      expect(
        await service.isAccessAllowed('/uploads/posts/once.jpg', null, null),
      ).toBe(true);
    });

    it('checks follow relationship for followers-only posts', async () => {
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        {
          postId: 'post-followers',
          post: {
            profileId: 'author-1',
            visibility: 'FOLLOWERS',
          },
        },
      ]);

      mockPrismaService.follow.findFirst.mockResolvedValueOnce({ id: 'f-1' });
      expect(
        await service.isAccessAllowed(
          '/uploads/posts/followers.jpg',
          'follower-user',
          'follower-profile',
        ),
      ).toBe(true);

      mockPrismaService.follow.findFirst.mockResolvedValueOnce(null);
      expect(
        await service.isAccessAllowed(
          '/uploads/posts/followers.jpg',
          'stranger-user',
          'stranger-profile',
        ),
      ).toBe(false);
    });

    it('gives the files of a private post to its author only, close friends included', async () => {
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        {
          postId: 'post-cf',
          post: {
            profileId: 'author-1',
            visibility: 'PRIVATE',
          },
        },
      ]);

      expect(
        await service.isAccessAllowed(
          '/uploads/posts/cf.jpg',
          'author-user',
          'author-1',
        ),
      ).toBe(true);

      mockPrismaService.closeFriend.findFirst.mockResolvedValueOnce({
        id: 'cf-1',
      });
      expect(
        await service.isAccessAllowed(
          '/uploads/posts/cf.jpg',
          'friend-user',
          'friend-profile',
        ),
      ).toBe(false);

      mockPrismaService.postMedia.findMany.mockResolvedValueOnce([
        {
          postId: 'post-other',
          post: {
            profileId: 'author-1',
            visibility: 'CUSTOM' as any,
          },
        },
      ]);
      expect(
        await service.isAccessAllowed(
          '/uploads/posts/other.jpg',
          'viewer-u',
          'viewer-p',
        ),
      ).toBe(false);
    });
  });

  describe('Story media', () => {
    it('allows the story author', async () => {
      mockPrismaService.story.findMany.mockResolvedValue([
        {
          id: 'story-1',
          profileId: 'author-1',
          isCloseFriendsOnly: false,
          profile: { privacyLevel: 'PUBLIC' },
        },
      ]);
      expect(
        await service.isAccessAllowed(
          '/uploads/stories/s1.jpg',
          'user-author',
          'author-1',
        ),
      ).toBe(true);
    });

    it('denies anonymous access to a story', async () => {
      mockPrismaService.story.findMany.mockResolvedValue([
        {
          id: 'story-1',
          profileId: 'author-1',
          isCloseFriendsOnly: false,
          profile: { privacyLevel: 'PRIVATE' },
        },
      ]);
      expect(
        await service.isAccessAllowed('/uploads/stories/s1.jpg', null, null),
      ).toBe(false);
    });

    it('keeps a story still to be published to its author', async () => {
      mockPrismaService.story.findMany.mockResolvedValue([
        {
          id: 'story-1',
          profileId: 'author-1',
          isCloseFriendsOnly: false,
          scheduledStatus: 'SCHEDULED',
          profile: { privacyLevel: 'PUBLIC' },
        },
      ]);
      const allowed = (userId: string, profileId: string) =>
        service.isAccessAllowed('/uploads/stories/s1.jpg', userId, profileId);

      expect(await allowed('viewer-u', 'viewer-p')).toBe(false);
      expect(await allowed('author-u', 'author-1')).toBe(true);
    });

    it('allows a public-profile story to any logged-in non-author viewer', async () => {
      mockPrismaService.story.findMany.mockResolvedValue([
        {
          id: 'story-1',
          expiresAt: LATER,
          profileId: 'author-1',
          isCloseFriendsOnly: false,
          profile: { privacyLevel: 'PUBLIC' },
        },
      ]);
      expect(
        await service.isAccessAllowed(
          '/uploads/stories/s1.jpg',
          'viewer-u',
          'viewer-p',
        ),
      ).toBe(true);
    });

    it('checks CloseFriend for close-friends-only stories regardless of profile privacy', async () => {
      mockPrismaService.story.findMany.mockResolvedValue([
        {
          id: 'story-cf',
          expiresAt: LATER,
          profileId: 'author-1',
          isCloseFriendsOnly: true,
          profile: { privacyLevel: 'PUBLIC' },
        },
      ]);

      mockPrismaService.closeFriend.findUnique.mockResolvedValueOnce({
        id: 'cf-1',
      });
      expect(
        await service.isAccessAllowed(
          '/uploads/stories/cf.jpg',
          'friend-u',
          'friend-p',
        ),
      ).toBe(true);

      mockPrismaService.closeFriend.findUnique.mockResolvedValueOnce(null);
      expect(
        await service.isAccessAllowed(
          '/uploads/stories/cf.jpg',
          'stranger-u',
          'stranger-p',
        ),
      ).toBe(false);
    });

    it('checks an ACCEPTED follow for a private-profile story', async () => {
      mockPrismaService.story.findMany.mockResolvedValue([
        {
          id: 'story-priv',
          expiresAt: LATER,
          profileId: 'author-1',
          isCloseFriendsOnly: false,
          profile: { privacyLevel: 'PRIVATE' },
        },
      ]);

      mockPrismaService.follow.findUnique.mockResolvedValueOnce({
        status: 'ACCEPTED',
      });
      expect(
        await service.isAccessAllowed(
          '/uploads/stories/priv.jpg',
          'follower-u',
          'follower-p',
        ),
      ).toBe(true);

      mockPrismaService.follow.findUnique.mockResolvedValueOnce({
        status: 'PENDING',
      });
      expect(
        await service.isAccessAllowed(
          '/uploads/stories/priv.jpg',
          'pending-u',
          'pending-p',
        ),
      ).toBe(false);
    });
  });

  describe('Message media', () => {
    it("looks a voice note up by the message's voice column, and refuses it to a stranger", async () => {
      mockPrismaService.message.findMany.mockResolvedValue([
        {
          id: 'msg-v',
          conversationId: 'conv-1',
          senderId: 'sender-p',
        },
      ]);

      await expect(
        service.isAccessAllowed('/uploads/voice.m4a', null, null),
      ).resolves.toBe(false);
      const { where } = mockPrismaService.message.findMany.mock.calls[0][0];
      expect(where.OR).toContainEqual({ voiceUrl: { contains: 'voice.m4a' } });
    });

    it("refuses a draft's media to anyone but its author, and asks for a comment's voice and a story's layer", async () => {
      mockPrismaService.editProject.findMany.mockResolvedValue([
        { profileId: 'author-1' },
      ]);

      await expect(
        service.isAccessAllowed('/uploads/draft.mp4', 'u-2', 'other-2'),
      ).resolves.toBe(false);
      await expect(
        service.isAccessAllowed('/uploads/draft.mp4', 'u-1', 'author-1'),
      ).resolves.toBe(true);
      expect(
        mockPrismaService.comment.findMany.mock.calls[0][0].where.OR,
      ).toContainEqual({ voiceUrl: { contains: 'draft.mp4' } });
      expect(
        mockPrismaService.story.findMany.mock.calls[0][0].where.OR,
      ).toContainEqual({ overlayUrl: { contains: 'draft.mp4' } });
    });

    it("gives a song of the library to any session though a draft starts with it, and a draft's own file still to its author only", async () => {
      const song = 'https://app.example/uploads/song.mp3';
      const drafts = [{ profileId: 'author-1', mediaUrl: song }];
      mockPrismaService.editProject.findMany.mockResolvedValue(drafts);
      mockPrismaService.audio.findMany.mockResolvedValue([{ url: song }]);
      const seenByOther = () =>
        service.isAccessAllowed('/uploads/song.mp3', 'u-2', 'other-2');

      await expect(seenByOther()).resolves.toBe(true);
      expect(mockPrismaService.audio.findMany).toHaveBeenCalledWith({
        where: { url: { in: [song] } },
        select: { url: true },
      });

      drafts.push({ profileId: 'author-1', mediaUrl: '/uploads/song.mp3' });
      await expect(seenByOther()).resolves.toBe(false);
    });

    it("gives a group's photo to its members only: not to someone who left or was removed, nor to a visitor", async () => {
      mockPrismaService.conversation.findMany.mockResolvedValue([
        { id: 'group-1' },
      ]);
      mockPrismaService.participant.findFirst.mockImplementation(
        async ({ where }) =>
          where.profileId === 'member-1' ? { id: 'part-1' } : null,
      );

      await expect(
        service.isAccessAllowed('/uploads/group.jpg', 'u-1', 'member-1'),
      ).resolves.toBe(true);
      // Leaving or being removed deletes the membership.
      await expect(
        service.isAccessAllowed('/uploads/group.jpg', 'u-2', 'former-2'),
      ).resolves.toBe(false);
      await expect(
        service.isAccessAllowed('/uploads/group.jpg', null, null),
      ).resolves.toBe(false);
      expect(
        mockPrismaService.conversation.findMany.mock.calls[0][0].where,
      ).toEqual({ avatarUrl: { in: ['/uploads/group.jpg'] } });
      expect(mockPrismaService.participant.findFirst).toHaveBeenCalledWith({
        where: {
          conversationId: 'group-1',
          profileId: 'member-1',
          deletedAt: null,
        },
        select: { id: true },
      });
    });

    it("never takes another host's group photo naming a file of this server for a use of it", async () => {
      // A group whose photo is another host's address with the path of
      // someone else's file: matched by exact address, it is no use of it.
      const groups = [
        {
          id: 'evil-group',
          avatarUrl:
            'https://x.test/uploads/3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.jpg',
        },
      ];
      mockPrismaService.conversation.findMany.mockImplementation(
        async ({ where }) =>
          groups.filter((group) =>
            'in' in where.avatarUrl
              ? where.avatarUrl.in.includes(group.avatarUrl)
              : where.OR?.some((or: { avatarUrl: { contains: string } }) =>
                  group.avatarUrl.includes(or.avatarUrl.contains),
                ),
          ),
      );

      await expect(
        service.isAccessAllowed(
          '/uploads/3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.jpg',
          'u-1',
          'victim-1',
        ),
      ).resolves.toBe(true);
      expect(mockPrismaService.participant.findFirst).not.toHaveBeenCalled();
    });

    it("gives a clip a studio draft keeps in its state to the draft's author only", async () => {
      mockPrismaService.$queryRaw.mockResolvedValue([
        { profileId: 'author-1' },
      ]);

      await expect(
        service.isAccessAllowed('/uploads/clip.mp4', 'u-1', 'author-1'),
      ).resolves.toBe(true);
      await expect(
        service.isAccessAllowed('/uploads/clip.mp4', 'u-2', 'other-2'),
      ).resolves.toBe(false);
      await expect(
        service.isAccessAllowed('/uploads/clip.mp4', null, null),
      ).resolves.toBe(false);
    });

    it('looks a draft clip up by its exact address through the index of clip addresses, and a stream file by its video', async () => {
      const looked = () =>
        mockPrismaService.$queryRaw.mock.calls.at(-1)?.slice(1) as unknown[];

      await service.isAccessAllowed('/uploads/clip.mp4', 'u-1', 'p-1');
      expect(JSON.stringify(looked())).toContain('"/uploads/clip.mp4"');

      const video = '3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d';
      await service.isAccessAllowed(
        `/uploads/${video}/master.m3u8`,
        'u-1',
        'p-1',
      );
      expect(JSON.stringify(looked())).toContain(`/uploads/${video}.mp4`);
      const call = mockPrismaService.$queryRaw.mock.calls.at(-1) as unknown[];
      const sql = (call[0] as string[]).join('?');
      expect(sql).toContain('?|');
      expect(JSON.stringify(call)).toContain('jsonb_path_query_array');
    });

    it.each([
      ['a Profile shows it as its picture', 'profile', 'avatar'],
      ['a Profile shows it as its cover', 'profile', 'cover'],
      ['a highlight shows it as its cover', 'highlight', 'coverUrl'],
      ['it is a track of the audio library', 'audio', 'url'],
    ] as const)(
      'keeps a file public when %s, even if a group or a draft also uses it',
      async (_what, table, column) => {
        mockPrismaService.conversation.findMany.mockResolvedValue([
          { id: 'group-1' },
        ]);
        mockPrismaService.$queryRaw.mockResolvedValue([
          { profileId: 'author-1' },
        ]);
        const { findMany } = mockPrismaService[table];
        for (const host of ['', 'https://app.example', 'http://api.example.']) {
          findMany.mockResolvedValueOnce([
            { [column]: `${host}/uploads/me.jpg` },
          ]);
          await expect(
            service.isAccessAllowed('/uploads/me.jpg', null, null),
          ).resolves.toBe(true);
        }
        expect(findMany.mock.calls[0][0].where.OR).toContainEqual({
          [column]: { contains: 'me.jpg' },
        });
        expect(findMany.mock.calls[0][0].select).toMatchObject({
          [column]: true,
        });

        // The address of a file kept somewhere else is no use of this one.
        findMany.mockResolvedValueOnce([
          { [column]: 'https://elsewhere.example/uploads/me.jpg' },
        ]);
        await expect(
          service.isAccessAllowed('/uploads/me.jpg', null, null),
        ).resolves.toBe(false);
      },
    );

    it('leaves a file a content row names to that row: a group or a draft using it does not make it private', async () => {
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        {
          postId: 'post-1',
          post: {
            profileId: 'author-1',
            visibility: 'PUBLIC',
            moderationStatus: 'APPROVED',
            deletedAt: null,
            archivedAt: null,
            profile: { privacyLevel: 'PUBLIC' },
          },
        },
      ]);
      mockPrismaService.$queryRaw.mockResolvedValue([
        { profileId: 'author-1' },
      ]);

      await expect(
        service.isAccessAllowed('/uploads/posted.mp4', null, null),
      ).resolves.toBe(true);
      expect(mockPrismaService.$queryRaw).not.toHaveBeenCalled();
      expect(mockPrismaService.conversation.findMany).not.toHaveBeenCalled();
    });

    it('denies anonymous access to a DM attachment', async () => {
      mockPrismaService.message.findMany.mockResolvedValue([
        {
          id: 'msg-1',
          conversationId: 'conv-1',
          senderId: 'sender-p',
        },
      ]);
      expect(
        await service.isAccessAllowed('/uploads/chat/m1.jpg', null, null),
      ).toBe(false);
      expect(mockPrismaService.participant.findFirst).not.toHaveBeenCalled();
    });

    it('denies a logged-in viewer who is not a participant in the conversation', async () => {
      mockPrismaService.message.findMany.mockResolvedValue([
        {
          id: 'msg-1',
          conversationId: 'conv-1',
          senderId: 'sender-p',
        },
      ]);
      mockPrismaService.participant.findFirst.mockResolvedValue(null);
      expect(
        await service.isAccessAllowed(
          '/uploads/chat/m1.jpg',
          'outsider-u',
          'outsider-p',
        ),
      ).toBe(false);
    });

    it('allows an active participant to a free (unlocked) message', async () => {
      mockPrismaService.message.findMany.mockResolvedValue([
        {
          id: 'msg-1',
          conversationId: 'conv-1',
          senderId: 'sender-p',
        },
      ]);
      mockPrismaService.participant.findFirst.mockResolvedValue({
        id: 'part-1',
      });
      expect(
        await service.isAccessAllowed(
          '/uploads/chat/m1.jpg',
          'recipient-u',
          'recipient-p',
        ),
      ).toBe(true);
      expect(mockPrismaService.participant.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            conversationId: 'conv-1',
            profileId: 'recipient-p',
            deletedAt: null,
          },
        }),
      );
    });

    it('serves a message that was once sent locked to every member', async () => {
      mockPrismaService.message.findMany.mockResolvedValue([
        {
          id: 'msg-once-locked',
          conversationId: 'conv-1',
          senderId: 'sender-p',
        },
      ]);
      mockPrismaService.participant.findFirst.mockResolvedValue({
        id: 'part-1',
      });
      expect(
        await service.isAccessAllowed(
          '/uploads/chat/once.jpg',
          'recipient-u',
          'recipient-p',
        ),
      ).toBe(true);
    });
  });

  describe('Cross-table match precedence', () => {
    it('denies a file a public post and a story closed to the viewer both name', async () => {
      // Every row that names the file must let the viewer have it.
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        {
          postId: 'attacker-post',
          post: {
            profileId: 'attacker-1',
            visibility: 'PUBLIC',
          },
        },
      ]);
      mockPrismaService.story.findMany.mockResolvedValue([
        {
          id: 'victim-story',
          expiresAt: LATER,
          profileId: 'victim-1',
          isCloseFriendsOnly: true,
          profile: { privacyLevel: 'PUBLIC' },
        },
      ]);
      mockPrismaService.closeFriend.findUnique.mockResolvedValue(null);

      expect(
        await service.isAccessAllowed(
          '/uploads/shared-key.jpg',
          'attacker-u',
          'attacker-1',
        ),
      ).toBe(false);
    });

    it('allows when every matched owner independently allows', async () => {
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        {
          postId: 'post-1',
          post: {
            profileId: 'author-1',
            visibility: 'PUBLIC',
          },
        },
      ]);
      mockPrismaService.story.findMany.mockResolvedValue([
        {
          id: 'story-1',
          expiresAt: LATER,
          profileId: 'author-2',
          isCloseFriendsOnly: false,
          profile: { privacyLevel: 'PUBLIC' },
        },
      ]);

      expect(
        await service.isAccessAllowed(
          '/uploads/shared-key.jpg',
          'viewer-u',
          'viewer-p',
        ),
      ).toBe(true);
    });
  });

  // The query finds the rows that hold the name of a file. Those whose address
  // is that of the file here decide; the others, only when nothing else is
  // known to use it.
  describe('A row that names the file here, or only holds its name', () => {
    const VIDEO = '3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d';
    const FILE = `/uploads/${VIDEO}.mp4`;
    const OTHER = '/uploads/0eff3516-d0bc-480f-8de9-33a24b7ded2a';
    const publicPost = {
      profileId: 'owner',
      visibility: 'PUBLIC',
      moderationStatus: 'VISIBLE',
      profile: { privacyLevel: 'PUBLIC' },
    };
    const HERE = [
      FILE,
      `https://app.example${FILE}`,
      `http://app.example${FILE}`,
      `https://API.example.:8443${FILE}?v=1`,
    ];
    const NOT_HERE = [
      `https://elsewhere.example${FILE}`,
      `https://app.example.elsewhere.example${FILE}`,
      `//elsewhere.example${FILE}`,
      `https://app.example/copies${FILE}`,
      `/uploads/copies/${VIDEO}.mp4`,
      `${FILE}?v=1`,
    ];
    // Of something its owner keeps from everyone else.
    const closed = [
      ['postMedia', 'url', { post: { ...publicPost, visibility: 'PRIVATE' } }],
      ['postMedia', 'url', { post: { ...publicPost, deletedAt: LATER } }],
      [
        'postMedia',
        'thumbnailUrl',
        { post: { ...publicPost, moderationStatus: 'REMOVED' } },
      ],
      [
        'story',
        'overlayUrl',
        {
          id: 's',
          profileId: 'owner',
          expiresAt: LATER,
          isCloseFriendsOnly: true,
          profile: { privacyLevel: 'PUBLIC' },
        },
      ],
      ['message', 'voiceUrl', { id: 'm', conversationId: 'c' }],
      [
        'comment',
        'voiceUrl',
        { profileId: 'owner', hiddenByWords: true, post: publicPost },
      ],
      ['collection', 'coverUrl', { profileId: 'owner' }],
      ['editProject', 'mediaUrl', { profileId: 'owner' }],
      ['liveStream', 'replayUrl', { hostId: 'owner', endedByStaff: false }],
      ['liveStream', 'replayUrl', { hostId: 'owner', endedByStaff: true }],
    ] as const;
    const seenBySomeoneElse = (file = FILE) =>
      service.isAccessAllowed(file, 'other-u', 'other');

    const isAPicture = (avatar = FILE) =>
      mockPrismaService.profile.findMany.mockResolvedValue([{ avatar }]);

    it.each(closed)(
      'keeps the file closed with a row of %s.%s that holds its name in any form, when nothing else uses it',
      async (table, column, row) => {
        const { findMany } = mockPrismaService[table];
        // Removed by moderation, or ended by staff, it is not its owner's.
        const isTakenDown = /"REMOVED"|"endedByStaff":true/.test(
          JSON.stringify(row),
        );
        for (const address of [...HERE, ...NOT_HERE]) {
          findMany.mockResolvedValue([{ ...row, [column]: address }]);
          mockPrismaService.participant.findFirst.mockResolvedValue(null);
          expect(await seenBySomeoneElse(), address).toBe(false);
          mockPrismaService.participant.findFirst.mockResolvedValue({
            id: 'member',
          });
          expect(
            await service.isAccessAllowed(FILE, 'owner-u', 'owner'),
            address,
          ).toBe(!isTakenDown);
        }
      },
    );

    it('needs every row that only holds the name to let the viewer have a file nothing else uses', async () => {
      const [address] = NOT_HERE;
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        { url: address, post: { ...publicPost, profileId: 'other' } },
      ]);
      expect(await seenBySomeoneElse()).toBe(true);
      mockPrismaService.collection.findMany.mockResolvedValue([
        { profileId: 'owner', coverUrl: address },
      ]);
      expect(await seenBySomeoneElse()).toBe(false);
    });

    it.each(closed)(
      'closes a file shown elsewhere with a row of %s.%s only when it names the file',
      async (table, column, row) => {
        isAPicture();
        mockPrismaService.participant.findFirst.mockResolvedValue(null);
        const { findMany } = mockPrismaService[table];
        for (const address of HERE) {
          findMany.mockResolvedValueOnce([{ ...row, [column]: address }]);
          expect(await seenBySomeoneElse(), address).toBe(false);
        }
        for (const address of NOT_HERE) {
          findMany.mockResolvedValueOnce([{ ...row, [column]: address }]);
          expect(await seenBySomeoneElse(), address).toBe(true);
        }
        // What the decision reads is asked for.
        expect(findMany.mock.calls[0][0].select).toMatchObject({
          [column]: true,
        });
      },
    );

    it.each([
      ['a group’s photo', 'conversation'],
      ['a clip of a studio draft', 'draft'],
    ])(
      'opens %s with a public post only when the post names the file',
      async (_what, use) => {
        if (use === 'draft') {
          mockPrismaService.$queryRaw.mockResolvedValue([
            { profileId: 'owner' },
          ]);
        } else {
          mockPrismaService.conversation.findMany.mockResolvedValue([
            { id: 'c-1' },
          ]);
          mockPrismaService.participant.findFirst.mockResolvedValue(null);
        }
        const postOf = (url: string) =>
          mockPrismaService.postMedia.findMany.mockResolvedValueOnce([
            { url, postId: 'p', post: { ...publicPost, profileId: 'other' } },
          ]);
        for (const address of NOT_HERE) {
          postOf(address);
          expect(await seenBySomeoneElse(), address).toBe(false);
        }
        for (const address of HERE) {
          postOf(address);
          expect(await seenBySomeoneElse(), address).toBe(true);
        }
      },
    );

    it('takes for a piece of a video the row that names the video or any piece of it, and no other', async () => {
      const piece = `/uploads/${VIDEO}/720p_003.ts`;
      isAPicture(piece);
      const closedBy = async (url: string) => {
        mockPrismaService.collection.findMany.mockResolvedValueOnce([
          { profileId: 'owner', coverUrl: url },
        ]);
        return !(await seenBySomeoneElse(piece));
      };
      for (const url of [
        ...HERE,
        piece,
        `/uploads/${VIDEO}/master.m3u8`,
        `https://app.example/uploads/${VIDEO}/thumb.jpg`,
        `/uploads/${VIDEO}.MOV`,
      ]) {
        expect(await closedBy(url), url).toBe(true);
      }
      for (const url of [
        ...NOT_HERE,
        `https://elsewhere.example${piece}`,
        `/uploads/${VIDEO}/../${OTHER}.mp4`,
        `${OTHER}/${VIDEO}.mp4`,
      ]) {
        expect(await closedBy(url), url).toBe(false);
      }
    });
  });

  describe('What moderation holds, and the stories staff see', () => {
    const content = async (what: string) => what === 'content';
    const live = async (what: string) => what === 'live';
    const asked = (
      viewer: string | null,
      isStaff?: (what: string) => Promise<boolean>,
    ) =>
      service.isAccessAllowed(
        '/uploads/x.jpg',
        viewer && `${viewer}-u`,
        viewer,
        isStaff,
      );
    const story = (over = {}) =>
      mockPrismaService.story.findMany.mockResolvedValue([
        {
          id: 'story-1',
          expiresAt: LATER,
          profileId: 'author',
          isCloseFriendsOnly: false,
          moderationStatus: 'VISIBLE',
          scheduledStatus: 'PUBLISHED',
          profile: { privacyLevel: 'PUBLIC' },
          ...over,
        },
      ]);

    beforeEach(() => {
      mockPrismaService.report.findFirst.mockReset().mockResolvedValue(null);
      mockPrismaService.block.findFirst.mockReset().mockResolvedValue(null);
      mockPrismaService.closeFriend.findUnique.mockReset();
      mockPrismaService.follow.findUnique.mockReset();
    });

    it('keeps a hidden story, post or comment to its author and staff who moderate content', async () => {
      const post = {
        profileId: 'author',
        visibility: 'PUBLIC',
        moderationStatus: 'HIDDEN',
        profile: { privacyLevel: 'PUBLIC' },
      };
      const sees = async () => [
        await asked('viewer'),
        await asked('author'),
        await asked(null, live),
        await asked(null, content),
      ];
      story({ moderationStatus: 'HIDDEN' });
      expect(await sees()).toEqual([false, true, false, true]);

      mockPrismaService.story.findMany.mockResolvedValue([]);
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        { postId: 'p', post },
      ]);
      expect(await sees()).toEqual([false, true, false, true]);

      mockPrismaService.postMedia.findMany.mockResolvedValue([]);
      mockPrismaService.comment.findMany.mockResolvedValue([
        {
          postId: 'p',
          profileId: 'author',
          moderationStatus: 'HIDDEN',
          parent: null,
          post: { ...post, profileId: 'other', moderationStatus: 'VISIBLE' },
        },
      ]);
      expect(await sees()).toEqual([false, true, false, true]);
    });

    it.each(['hiddenByWords', 'awaitingApproval'])(
      "keeps a comment the post's author keeps back (%s) to its writer, that author and staff",
      async (flag) => {
        const comment = (over: object) =>
          mockPrismaService.comment.findMany.mockResolvedValue([
            {
              id: 'c-1',
              postId: 'p',
              profileId: 'writer',
              moderationStatus: 'VISIBLE',
              parent: null,
              post: {
                profileId: 'author',
                visibility: 'PUBLIC',
                moderationStatus: 'VISIBLE',
                profile: { privacyLevel: 'PUBLIC' },
              },
              ...over,
            },
          ]);
        const sees = async () => [
          await asked('viewer'),
          await asked('writer'),
          await asked('author'),
          await asked('answered'),
          await asked(null, live),
          await asked(null, content),
        ];
        comment({ [flag]: true });
        expect(await sees()).toEqual([false, true, true, false, false, true]);

        // A reply under one, shown to the one it answers too.
        const parent = {
          profileId: 'answered',
          moderationStatus: 'VISIBLE',
          [flag]: true,
        };
        comment({ parent });
        expect(await sees()).toEqual([false, true, true, true, false, true]);
        comment({ parent, [flag]: true });
        expect(await sees()).toEqual([false, true, true, false, false, true]);

        comment({});
        expect(await asked('viewer')).toBe(true);
        expect(
          mockPrismaService.comment.findMany.mock.lastCall?.[0].select,
        ).toMatchObject({ [flag]: true, parent: { select: { [flag]: true } } });
      },
    );

    it('keeps a reply under a hidden comment to its author, and shows staff the files of a comment they judge', async () => {
      const comment = (over = {}) =>
        mockPrismaService.comment.findMany.mockResolvedValue([
          {
            id: 'c-1',
            postId: 'p',
            profileId: 'author',
            moderationStatus: 'VISIBLE',
            parent: null,
            post: {
              profileId: 'other',
              visibility: 'PUBLIC',
              moderationStatus: 'VISIBLE',
              profile: { privacyLevel: 'PUBLIC' },
            },
            ...over,
          },
        ]);
      comment({ parent: { moderationStatus: 'HIDDEN' } });
      expect(await asked('viewer')).toBe(false);
      expect(await asked('author')).toBe(true);
      expect(await asked(null, content)).toBe(true);

      const post = {
        profileId: 'other',
        visibility: 'PUBLIC',
        profile: { privacyLevel: 'PRIVATE' },
      };
      comment({ post: { ...post, moderationStatus: 'HIDDEN' } });
      expect(await asked('viewer')).toBe(false);
      expect(await asked(null, content)).toBe(true);

      comment({ post: { ...post, moderationStatus: 'VISIBLE' } });
      expect(await asked(null, content)).toBe(false);
      mockPrismaService.report.findFirst.mockResolvedValueOnce({ id: 'r' });
      expect(await asked(null, content)).toBe(true);
      expect(
        mockPrismaService.report.findFirst.mock.lastCall?.[0].where,
      ).toMatchObject({ targetType: 'COMMENT', targetId: 'c-1' });
    });

    it('keeps a public post from whoever is blocked', async () => {
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        {
          postId: 'p',
          post: {
            profileId: 'author',
            visibility: 'PUBLIC',
            moderationStatus: 'VISIBLE',
            profile: { privacyLevel: 'PUBLIC' },
          },
        },
      ]);
      mockPrismaService.block.findFirst.mockResolvedValue({ id: 'b' });
      expect(await asked('viewer')).toBe(false);
      expect(await asked('author')).toBe(true);
      mockPrismaService.block.findFirst.mockResolvedValue(null);
      expect(await asked('viewer')).toBe(true);
    });

    it('keeps a story from whoever is blocked, and from a close friend who no longer follows a private account', async () => {
      story();
      mockPrismaService.block.findFirst.mockResolvedValueOnce({ id: 'b' });
      expect(await asked('viewer')).toBe(false);
      expect(await asked('viewer')).toBe(true);

      story({ isCloseFriendsOnly: true, profile: { privacyLevel: 'PRIVATE' } });
      mockPrismaService.closeFriend.findUnique.mockResolvedValue({ id: 'cf' });
      mockPrismaService.follow.findUnique.mockResolvedValue(null);
      expect(await asked('viewer')).toBe(false);
      mockPrismaService.follow.findUnique.mockResolvedValue({
        status: 'ACCEPTED',
      });
      expect(await asked('viewer')).toBe(true);
    });

    it('shows staff who moderate content a story for everyone, one flagged for them and one reported', async () => {
      story();
      expect(await asked(null, content)).toBe(true);
      expect(await asked(null, live)).toBe(false);

      story({ isCloseFriendsOnly: true });
      expect(await asked(null, content)).toBe(false);
      mockPrismaService.report.findFirst.mockResolvedValueOnce({ id: 'r' });
      expect(await asked(null, content)).toBe(true);
      expect(
        mockPrismaService.report.findFirst.mock.lastCall?.[0].where,
      ).toMatchObject({ targetType: 'STORY', targetId: 'story-1' });

      story({ isCloseFriendsOnly: true, moderationStatus: 'FLAGGED' });
      expect(await asked(null, content)).toBe(true);
      story({ scheduledStatus: 'SCHEDULED' });
      expect(await asked(null, content)).toBe(false);
    });

    it('once a story ends keeps its files to its author, whoever sees a highlight of it and staff who moderate content', async () => {
      story({ expiresAt: new Date(Date.now() - 1000) });
      expect(await asked('viewer')).toBe(false);
      expect(await asked('viewer', live)).toBe(false);
      expect(await asked('author')).toBe(true);
      expect(await asked('viewer', content)).toBe(true);
      expect(await asked(null, content)).toBe(true);

      mockPrismaService.highlightStory.findMany.mockResolvedValue([
        { storyId: 'story-1', highlight: { profileId: 'author' } },
      ]);
      expect(await asked('viewer')).toBe(true);
      mockPrismaService.block.findFirst.mockResolvedValueOnce({ id: 'b' });
      expect(await asked('viewer')).toBe(false);
    });

    describe('a file an ended story shares with something else', () => {
      const ENDED = new Date(Date.now() - 1000);
      const row = (over = {}) => ({
        id: 'story-1',
        expiresAt: ENDED,
        profileId: 'author',
        isCloseFriendsOnly: false,
        moderationStatus: 'VISIBLE',
        scheduledStatus: 'PUBLISHED',
        profile: { privacyLevel: 'PUBLIC' },
        ...over,
      });
      const stories = (...rows: object[]) =>
        mockPrismaService.story.findMany.mockResolvedValue(rows);
      const post = (over = {}) =>
        mockPrismaService.postMedia.findMany.mockResolvedValue([
          {
            postId: 'p',
            post: {
              profileId: 'author',
              visibility: 'PUBLIC',
              moderationStatus: 'VISIBLE',
              profile: { privacyLevel: 'PUBLIC' },
              ...over,
            },
          },
        ]);

      it('opens with a post or another story of its author the viewer may see', async () => {
        stories(row());
        post();
        expect(await asked('viewer')).toBe(true);

        mockPrismaService.postMedia.findMany.mockResolvedValue([]);
        stories(row(), row({ id: 'story-2', expiresAt: LATER }));
        expect(await asked('viewer')).toBe(true);
        stories(row(), row({ id: 'story-2' }));
        expect(await asked('viewer')).toBe(false);
        mockPrismaService.highlightStory.findMany.mockResolvedValue([
          { storyId: 'story-2', highlight: { profileId: 'author' } },
        ]);
        expect(await asked('viewer')).toBe(true);
      });

      it('stays closed when the other is of someone else, or not for the viewer', async () => {
        stories(row());
        post({ profileId: 'other' });
        expect(await asked('viewer')).toBe(false);
        post({ visibility: 'PRIVATE' });
        expect(await asked('viewer')).toBe(false);
        // Without a Profile that looks, nothing says it could be seen.
        post();
        expect(await asked(null)).toBe(false);
      });

      it.each([
        ['hidden by moderation', { moderationStatus: 'HIDDEN' }],
        ['removed by moderation', { moderationStatus: 'REMOVED' }],
        ['deleted', { deletedAt: ENDED }],
        ['for close friends', { isCloseFriendsOnly: true }],
        ['of a private account', { profile: { privacyLevel: 'PRIVATE' } }],
        ['still to be published', { scheduledStatus: 'SCHEDULED' }],
      ])('stays closed by a story also %s', async (_why, over) => {
        stories(row(over));
        post();
        expect(await asked('viewer')).toBe(false);
      });

      it('opens as the cover of a highlight its author shows the viewer, though the story is no longer in it', async () => {
        const covers = (storyIds: string[], coverUrl = '/uploads/x.jpg') =>
          mockPrismaService.highlight.findMany.mockResolvedValue([
            { coverUrl, stories: storyIds.map((storyId) => ({ storyId })) },
          ]);
        const held = (over = {}) =>
          mockPrismaService.story.findMany
            .mockResolvedValueOnce([row()])
            .mockResolvedValueOnce([row({ id: 'in-it', ...over })]);
        mockPrismaService.highlightStory.findMany.mockImplementation(
          async ({ where }) =>
            where.storyId.in.includes('in-it')
              ? [{ storyId: 'in-it', highlight: { profileId: 'author' } }]
              : [],
        );
        covers(['in-it']);
        held();
        expect(await asked('viewer')).toBe(true);
        expect(mockPrismaService.highlight.findMany).toHaveBeenCalledWith({
          where: {
            profileId: 'author',
            coverUrl: { endsWith: '/uploads/x.jpg' },
          },
          select: { coverUrl: true, stories: { select: { storyId: true } } },
        });

        // Saved with this server's own host, it is the same file; with
        // another's, it is not.
        covers(['in-it'], 'https://app.example/uploads/x.jpg');
        held();
        expect(await asked('viewer')).toBe(true);
        covers(['in-it'], 'https://elsewhere.example/uploads/x.jpg');
        stories(row());
        expect(await asked('viewer')).toBe(false);
        covers(['in-it']);

        // One that shows the viewer nothing is not shown to them.
        held({ moderationStatus: 'HIDDEN' });
        expect(await asked('viewer')).toBe(false);
        covers([]);
        stories(row());
        expect(await asked('viewer')).toBe(false);
      });
    });

    it('looks for a highlight only for an ended story of someone else', async () => {
      story();
      await asked('viewer');
      story({ expiresAt: new Date(Date.now() - 1000) });
      await asked('author');
      expect(mockPrismaService.highlightStory.findMany).not.toHaveBeenCalled();

      await asked('viewer');
      expect(mockPrismaService.highlightStory.findMany).toHaveBeenCalledOnce();
    });
  });

  // A report of what a private account shows its followers is judged by staff
  // who can see it, and only while it is open.
  describe('Reported posts', () => {
    const staffFor = (permission: string) => async (what: string) =>
      what === permission;
    const reported = (targetType: 'POST' | 'LIVE' | null) =>
      mockPrismaService.report.findFirst.mockImplementation(
        async ({ where }) =>
          where.targetType === targetType &&
          where.targetId === (targetType === 'POST' ? 'post-1' : 'live-1')
            ? { id: 'r' }
            : null,
      );
    const asked = (isStaff?: (what: string) => Promise<boolean>) =>
      service.isAccessAllowed('/uploads/x.mp4', null, null, isStaff);

    beforeEach(() => {
      mockPrismaService.report.findFirst.mockReset();
      mockPrismaService.postMedia.findMany.mockResolvedValue([
        {
          postId: 'post-1',
          post: {
            profileId: 'author-1',
            visibility: 'PUBLIC',
            moderationStatus: 'VISIBLE',
            profile: { privacyLevel: 'PRIVATE' },
          },
        },
      ]);
      mockPrismaService.liveStream.findUnique.mockResolvedValue({
        id: 'live-1',
      });
    });

    it('shows a reported post of a private account to staff who moderate content', async () => {
      reported('POST');
      expect(await asked(staffFor('content'))).toBe(true);
      expect(await asked(staffFor('live'))).toBe(false);
      // Only a report nobody settled yet.
      expect(
        mockPrismaService.report.findFirst.mock.calls[0][0].where.status,
      ).toEqual({ in: ['PENDING', 'REVIEWING'] });
    });

    it('shows the post a reported live was shared as to staff who moderate lives', async () => {
      reported('LIVE');
      expect(await asked(staffFor('live'))).toBe(true);
      expect(await asked(staffFor('content'))).toBe(false);
    });

    it('shows staff nothing of one nobody reported, nor of one that was no live', async () => {
      reported(null);
      expect(await asked(async () => true)).toBe(false);
      reported('LIVE');
      mockPrismaService.liveStream.findUnique.mockResolvedValue(null);
      expect(await asked(async () => true)).toBe(false);
    });

    it('looks for no report for whoever is not staff', async () => {
      reported('POST');
      expect(await asked()).toBe(false);
      expect(mockPrismaService.report.findFirst).not.toHaveBeenCalled();
    });
  });

  // Content removed by moderation is kept for its appeal and shown to
  // nobody, its author included: its files are for staff who moderate.
  describe('Removed content', () => {
    const publicPost = (moderationStatus: string) => ({
      profileId: 'author-1',
      visibility: 'PUBLIC',
      moderationStatus,
      profile: { privacyLevel: 'PUBLIC' },
    });
    const staff = () => Promise.resolve(true);
    const notStaff = vi.fn(() => Promise.resolve(false));

    it('asks for whether the post is removed, its comments and stories too', async () => {
      await service.isAccessAllowed('/uploads/a.jpg', null, null);

      const postSelect =
        mockPrismaService.postMedia.findMany.mock.calls[0][0].select;
      expect(postSelect.post.select.moderationStatus).toBe(true);
      const storySelect =
        mockPrismaService.story.findMany.mock.calls[0][0].select;
      expect(storySelect.moderationStatus).toBe(true);
      const commentSelect =
        mockPrismaService.comment.findMany.mock.calls[0][0].select;
      expect(commentSelect.moderationStatus).toBe(true);
      expect(commentSelect.post.select.moderationStatus).toBe(true);
      expect(commentSelect.parent.select.moderationStatus).toBe(true);
    });

    it('keeps a reply under a visible comment as public as its post', async () => {
      mockPrismaService.comment.findMany.mockResolvedValueOnce([
        {
          postId: 'post-1',
          moderationStatus: 'VISIBLE',
          parent: { moderationStatus: 'VISIBLE' },
          post: publicPost('VISIBLE'),
        },
      ]);
      expect(
        await service.isAccessAllowed('/uploads/x.jpg', null, null, notStaff),
      ).toBe(true);
    });

    it('counts a canonical path asked with no staff check as no staff', async () => {
      mockPrismaService.postMedia.findMany.mockResolvedValueOnce([
        { postId: 'post-1', post: publicPost('REMOVED') },
      ]);

      await expect(
        service.isPathAllowed('a.jpg', 'u-1', 'author-1'),
      ).resolves.toBe(false);
    });

    it('refuses a removed post, story or comment to everyone but staff, its author included', async () => {
      const cases = [
        () =>
          mockPrismaService.postMedia.findMany.mockResolvedValueOnce([
            { postId: 'post-1', post: publicPost('REMOVED') },
          ]),
        () =>
          mockPrismaService.story.findMany.mockResolvedValueOnce([
            {
              id: 'story-1',
              profileId: 'author-1',
              isCloseFriendsOnly: false,
              moderationStatus: 'REMOVED',
              profile: { privacyLevel: 'PUBLIC' },
            },
          ]),
        () =>
          mockPrismaService.comment.findMany.mockResolvedValueOnce([
            {
              postId: 'post-1',
              moderationStatus: 'REMOVED',
              post: publicPost('VISIBLE'),
            },
          ]),
        // A reply's file goes with the comment it answers.
        () =>
          mockPrismaService.comment.findMany.mockResolvedValueOnce([
            {
              postId: 'post-1',
              moderationStatus: 'VISIBLE',
              parent: { moderationStatus: 'REMOVED' },
              post: publicPost('VISIBLE'),
            },
          ]),
        // A comment's file goes with its post.
        () =>
          mockPrismaService.comment.findMany.mockResolvedValueOnce([
            {
              postId: 'post-1',
              moderationStatus: 'VISIBLE',
              post: publicPost('REMOVED'),
            },
          ]),
      ];
      for (const match of cases) {
        for (const [user, profile] of [
          ['author-u', 'author-1'],
          ['viewer-u', 'viewer-1'],
          [null, null],
        ]) {
          match();
          expect(
            await service.isAccessAllowed('/uploads/x.jpg', user, profile),
          ).toBe(false);
          match();
          expect(
            await service.isAccessAllowed(
              '/uploads/x.jpg',
              user,
              profile,
              notStaff,
            ),
          ).toBe(false);
        }
        match();
        expect(
          await service.isAccessAllowed('/uploads/x.jpg', null, null, staff),
        ).toBe(true);
      }
    });

    it('asks whether the viewer is staff only for a file of removed content', async () => {
      mockPrismaService.postMedia.findMany.mockResolvedValueOnce([
        { postId: 'post-1', post: publicPost('VISIBLE') },
      ]);
      expect(
        await service.isAccessAllowed('/uploads/x.jpg', null, null, notStaff),
      ).toBe(true);
      expect(notStaff).not.toHaveBeenCalled();
    });

    it("asks for whether the post or story is in its author's Recently deleted", async () => {
      await service.isAccessAllowed('/uploads/x.jpg', null, null, notStaff);
      expect(
        mockPrismaService.postMedia.findMany.mock.calls[0][0].select.post.select
          .deletedAt,
      ).toBe(true);
      expect(
        mockPrismaService.story.findMany.mock.calls[0][0].select.deletedAt,
      ).toBe(true);
      expect(
        mockPrismaService.comment.findMany.mock.calls[0][0].select.post.select
          .deletedAt,
      ).toBe(true);
    });

    it('gives a file of a deleted post, frame, story, or of a comment on a deleted post, to its author only', async () => {
      const deletedPost = { ...publicPost('VISIBLE'), deletedAt: new Date() };
      const cases = [
        () =>
          mockPrismaService.postMedia.findMany.mockResolvedValueOnce([
            { postId: 'post-1', post: deletedPost },
          ]),
        () =>
          mockPrismaService.story.findMany.mockResolvedValueOnce([
            {
              id: 'story-1',
              profileId: 'author-1',
              isCloseFriendsOnly: false,
              moderationStatus: 'VISIBLE',
              deletedAt: new Date(),
              profile: { privacyLevel: 'PUBLIC' },
            },
          ]),
        () =>
          mockPrismaService.comment.findMany.mockResolvedValueOnce([
            {
              postId: 'post-1',
              moderationStatus: 'VISIBLE',
              post: deletedPost,
            },
          ]),
      ];
      for (const match of cases) {
        for (const [user, profile] of [
          ['viewer-u', 'viewer-1'],
          [null, null],
        ]) {
          match();
          expect(
            await service.isAccessAllowed(
              '/uploads/x.jpg',
              user,
              profile,
              staff,
            ),
          ).toBe(false);
        }
        match();
        expect(
          await service.isAccessAllowed(
            '/uploads/x.jpg',
            'author-u',
            'author-1',
            notStaff,
          ),
        ).toBe(true);
      }
    });

    it.each([
      ['an archived post or frame', { archivedAt: new Date() }, false],
      ['one scheduled for later', { scheduledStatus: 'SCHEDULED' }, true],
    ])(
      'gives a file of %s, or of a comment on one, to its author only',
      async (_what, state, staffMay) => {
        const archivedPost = {
          ...publicPost('VISIBLE'),
          deletedAt: null,
          archivedAt: null,
          ...state,
        };
        await service.isAccessAllowed('/uploads/x.jpg', null, null, notStaff);
        expect(
          mockPrismaService.postMedia.findMany.mock.calls[0][0].select.post
            .select.archivedAt,
        ).toBe(true);
        const cases = [
          () =>
            mockPrismaService.postMedia.findMany.mockResolvedValueOnce([
              { postId: 'post-1', post: archivedPost },
            ]),
          () =>
            mockPrismaService.comment.findMany.mockResolvedValueOnce([
              {
                postId: 'post-1',
                moderationStatus: 'VISIBLE',
                post: archivedPost,
              },
            ]),
        ];
        for (const match of cases) {
          for (const [user, profile] of [
            ['viewer-u', 'viewer-1'],
            [null, null],
          ]) {
            match();
            expect(
              await service.isAccessAllowed(
                '/uploads/x.jpg',
                user,
                profile,
                notStaff,
              ),
            ).toBe(false);
          }
          // Staff who moderate content may have to judge a scheduled one.
          match();
          expect(
            await service.isAccessAllowed(
              '/uploads/x.jpg',
              'viewer-u',
              'viewer-1',
              staff,
            ),
          ).toBe(staffMay);
          match();
          expect(
            await service.isAccessAllowed(
              '/uploads/x.jpg',
              'author-u',
              'author-1',
              notStaff,
            ),
          ).toBe(true);
        }
      },
    );

    it("still checks the other rows naming a file of the author's deleted post", async () => {
      mockPrismaService.postMedia.findMany.mockResolvedValueOnce([
        {
          postId: 'post-1',
          post: { ...publicPost('VISIBLE'), deletedAt: new Date() },
        },
      ]);
      mockPrismaService.collection.findMany.mockResolvedValueOnce([
        { profileId: 'someone-else' },
      ]);
      expect(
        await service.isAccessAllowed(
          '/uploads/x.jpg',
          'author-u',
          'author-1',
          notStaff,
        ),
      ).toBe(false);
    });

    it('lets staff past a removed post but still checks the other rows naming the file', async () => {
      mockPrismaService.postMedia.findMany.mockResolvedValueOnce([
        { postId: 'post-1', post: publicPost('REMOVED') },
      ]);
      mockPrismaService.collection.findMany.mockResolvedValueOnce([
        { profileId: 'someone-else' },
      ]);
      expect(
        await service.isAccessAllowed('/uploads/x.jpg', null, null, staff),
      ).toBe(false);
    });
  });

  describe('Live recordings', () => {
    const folder = '0f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f';
    const segment = `/uploads/${folder}/720p_001.ts`;
    const replay = (over: Record<string, unknown> = {}) => ({
      hostId: 'host-1',
      endedByStaff: false,
      hlsUrl: null,
      replayUrl: `/uploads/${folder}/master.m3u8`,
      ...over,
    });

    it.each([
      ['a piece', segment],
      ['the whole video', `/uploads/${folder}.mp4`],
    ])('is its host’s only: %s', async (_what, file) => {
      mockPrismaService.liveStream.findMany.mockResolvedValue([replay()]);
      expect(await service.isAccessAllowed(file, 'u-1', 'host-1')).toBe(true);
      expect(await service.isAccessAllowed(file, 'u-2', 'viewer-1')).toBe(
        false,
      );
      expect(await service.isAccessAllowed(file, null, null)).toBe(false);
      // Found by its folder, the only thing its row names.
      expect(mockPrismaService.liveStream.findMany).toHaveBeenCalledWith({
        where: {
          OR: expect.arrayContaining([
            { replayUrl: { contains: `${folder}/` } },
          ]),
        },
        select: {
          hlsUrl: true,
          replayUrl: true,
          thumbnailUrl: true,
          hostId: true,
          endedByStaff: true,
        },
      });
      // One kept somewhere else is no recording of this server's: it does not
      // close a file shown here.
      mockPrismaService.profile.findMany.mockResolvedValue([{ avatar: file }]);
      mockPrismaService.liveStream.findMany.mockResolvedValue([
        replay({
          endedByStaff: true,
          replayUrl: `https://elsewhere.example/uploads/${folder}/master.m3u8`,
        }),
      ]);
      expect(await service.isAccessAllowed(file, 'u-2', 'viewer-1')).toBe(true);
    });

    it('gives the recording of a broadcast ended by staff to staff who moderate lives only, not even to its host', async () => {
      mockPrismaService.liveStream.findMany.mockResolvedValue([
        replay({ endedByStaff: true }),
      ]);
      expect(await service.isAccessAllowed(segment, 'u-1', 'host-1')).toBe(
        false,
      );
      const staffFor = (permission: string) => async (what: string) =>
        what === permission;
      expect(
        await service.isAccessAllowed(segment, null, null, staffFor('live')),
      ).toBe(true);
      expect(
        await service.isAccessAllowed(segment, null, null, staffFor('content')),
      ).toBe(false);
      // Another row naming the file still decides for itself.
      mockPrismaService.liveStream.findMany.mockResolvedValue([
        replay({ endedByStaff: true }),
        replay(),
      ]);
      expect(
        await service.isAccessAllowed(segment, null, null, staffFor('live')),
      ).toBe(false);
    });
  });

  // A session acting as SHOP by someone who works on it: the Profile is the
  // owner's, the person is not.
  describe('A team member acting as a Profile', () => {
    const SHOP = 'shop';
    const FILE = '/uploads/a.jpg';
    const ENDED = new Date(Date.now() - 3_600_000);
    type Role = 'ADMINISTRATOR' | 'EDITOR';
    type Rows = Partial<
      Record<
        | 'postMedia'
        | 'story'
        | 'comment'
        | 'message'
        | 'collection'
        | 'editProject'
        | 'liveStream',
        object[]
      >
    >;
    const rows = (found: Rows) => {
      for (const [table, list] of Object.entries(found)) {
        mockPrismaService[table as keyof Rows].findMany.mockResolvedValue(list);
      }
    };
    const post = (over = {}) => ({
      profileId: SHOP,
      visibility: 'PUBLIC',
      moderationStatus: 'VISIBLE',
      scheduledStatus: 'PUBLISHED',
      profile: { privacyLevel: 'PUBLIC' },
      ...over,
    });
    const media = (over = {}, url = FILE) => ({
      url,
      postId: 'post-1',
      post: post(over),
    });
    const story = (over = {}) => ({
      id: 'story-1',
      url: FILE,
      expiresAt: LATER,
      profileId: SHOP,
      isCloseFriendsOnly: false,
      moderationStatus: 'VISIBLE',
      scheduledStatus: 'PUBLISHED',
      profile: { privacyLevel: 'PUBLIC' },
      ...over,
    });
    const comment = (over = {}) => ({
      id: 'comment-1',
      url: FILE,
      profileId: 'someone',
      moderationStatus: 'VISIBLE',
      parent: null,
      post: post(),
      ...over,
    });
    const message = { id: 'm-1', conversationId: 'c-1', senderId: SHOP };
    const recording = { hostId: SHOP, endedByStaff: false };

    const asked = (role: Role | null, file = FILE, staff = false) =>
      service.isAccessAllowed(
        file,
        role ? 'member' : 'owner',
        SHOP,
        async () => staff,
        role,
      );
    // What the owner, an administrator and an editor get.
    const allThree = async (file = FILE) => [
      await asked(null, file),
      await asked('ADMINISTRATOR', file),
      await asked('EDITOR', file),
    ];

    beforeEach(() => {
      mockPrismaService.participant.findFirst.mockResolvedValue({ id: 'p-1' });
      mockPrismaService.follow.findUnique.mockResolvedValue(null);
    });

    // Runs with what an editor may do changed, as another role would have it.
    const withActions = async (
      actions: (typeof ROLE_ACTIONS)['EDITOR'],
      run: () => Promise<void>,
    ) => {
      const before = ROLE_ACTIONS.EDITOR;
      ROLE_ACTIONS.EDITOR = actions;
      try {
        await run();
      } finally {
        ROLE_ACTIONS.EDITOR = before;
      }
    };

    const SHOWN: Array<[string, Rows]> = [
      [
        'a post of someone else',
        { postMedia: [media({ profileId: 'other' })] },
      ],
      ['a post of the Profile', { postMedia: [media()] }],
      [
        'a post of the Profile for nobody else',
        { postMedia: [media({ visibility: 'PRIVATE' })] },
      ],
      ['a story running', { story: [story({ isCloseFriendsOnly: true })] }],
      ['a comment', { comment: [comment()] }],
    ];
    const AUTHOR_ONLY: Array<[string, Rows]> = [
      ['an archived post', { postMedia: [media({ archivedAt: ENDED })] }],
      ['a deleted post', { postMedia: [media({ deletedAt: ENDED })] }],
      [
        'a scheduled post',
        { postMedia: [media({ scheduledStatus: 'SCHEDULED' })] },
      ],
      [
        'a post hidden by moderation',
        { postMedia: [media({ moderationStatus: 'HIDDEN' })] },
      ],
      ['a story that ended', { story: [story({ expiresAt: ENDED })] }],
      ['a deleted story', { story: [story({ deletedAt: ENDED })] }],
      [
        'a scheduled story',
        { story: [story({ scheduledStatus: 'SCHEDULED' })] },
      ],
      [
        'a story hidden by moderation',
        { story: [story({ moderationStatus: 'HIDDEN' })] },
      ],
      [
        'a comment on an archived post',
        { comment: [comment({ post: post({ archivedAt: ENDED }) })] },
      ],
      [
        'a comment of theirs hidden by moderation',
        {
          comment: [comment({ profileId: SHOP, moderationStatus: 'HIDDEN' })],
        },
      ],
      [
        'a reply of theirs under a hidden comment',
        {
          comment: [
            comment({
              profileId: SHOP,
              parent: { profileId: 'x', moderationStatus: 'HIDDEN' },
            }),
          ],
        },
      ],
    ];
    const HELD: Array<[string, Rows]> = [
      ['a comment kept back', { comment: [comment({ hiddenByWords: true })] }],
      [
        'a comment waiting for approval',
        { comment: [comment({ awaitingApproval: true })] },
      ],
    ];

    it.each([...SHOWN, ...AUTHOR_ONLY, ...HELD])(
      'has the files of %s, as its owner',
      async (_what, found) => {
        rows(found);
        expect(await allThree()).toEqual([true, true, true]);
      },
    );

    it.each(SHOWN)(
      'has the files of %s whatever the actions of their role',
      async (_what, found) => {
        rows(found);
        await withActions([], async () => {
          expect(await asked('EDITOR')).toBe(true);
        });
      },
    );

    it.each(AUTHOR_ONLY)(
      'has the files of %s only with a role that manages the content',
      async (_what, found) => {
        rows(found);
        await withActions(['comments.answer', 'analytics.read'], async () => {
          expect(await asked('EDITOR')).toBe(false);
          expect(await asked(null)).toBe(true);
        });
      },
    );

    it.each(HELD)(
      'has the files of %s only with a role that answers comments',
      async (_what, found) => {
        rows(found);
        await withActions(['content.manage'], async () => {
          expect(await asked('EDITOR')).toBe(false);
        });
      },
    );

    it('has the file of a story that ended while a highlight of the Profile holds it, whatever their role', async () => {
      rows({ story: [story({ expiresAt: ENDED })] });
      mockPrismaService.highlightStory.findMany.mockResolvedValue([
        { storyId: 'story-1', highlight: { profileId: SHOP } },
      ]);
      await withActions([], async () => {
        expect(await asked('EDITOR')).toBe(true);
      });
    });

    it('is told of a detached file as the Profile only with a role that manages the content', async () => {
      await asked('EDITOR');
      expect(mockStoredFiles.areReadableBy).toHaveBeenLastCalledWith(
        [FILE],
        SHOP,
      );
      await withActions([], async () => {
        await asked('EDITOR');
      });
      expect(mockStoredFiles.areReadableBy).toHaveBeenLastCalledWith(
        [FILE],
        null,
      );
    });

    it('has nothing of others the Profile does not see', async () => {
      const blocked = () =>
        mockPrismaService.block.findFirst.mockResolvedValueOnce({ id: 'b' });
      for (const [found, before] of [
        [{ postMedia: [media({ profileId: 'other', visibility: 'PRIVATE' })] }],
        [{ postMedia: [media({ profileId: 'other', archivedAt: ENDED })] }],
        [{ postMedia: [media({ profileId: 'other' })] }, blocked],
        [
          {
            postMedia: [],
            story: [story({ profileId: 'other', expiresAt: ENDED })],
          },
        ],
        [
          {
            story: [story({ profileId: 'other', isCloseFriendsOnly: true })],
          },
        ],
      ] as Array<[Rows, (() => void)?]>) {
        rows(found);
        before?.();
        expect(await asked('ADMINISTRATOR')).toBe(false);
      }
    });

    it.each([
      ['a message or a voice note', { message: [message] }],
      ['the cover of a collection', { collection: [{ profileId: SHOP }] }],
      ['the media of a studio draft', { editProject: [{ profileId: SHOP }] }],
      ['a recording not shared', { liveStream: [recording] }],
    ] as Array<[string, Rows]>)(
      'has no file of %s, whatever their role, and its owner does',
      async (_what, found) => {
        rows(found);
        expect(await allThree()).toEqual([true, false, false]);
      },
    );

    it("has neither a group's photo nor a clip of a studio draft, which its owner has", async () => {
      // Uploaded by them for the Profile: only its use closes it.
      mockPrismaService.storedFile.findFirst.mockResolvedValue({ key: FILE });
      mockPrismaService.conversation.findMany.mockResolvedValue([
        { id: 'c-1' },
      ]);
      expect(await allThree()).toEqual([true, false, false]);

      mockPrismaService.conversation.findMany.mockResolvedValue([]);
      mockPrismaService.$queryRaw.mockResolvedValue([{ profileId: SHOP }]);
      expect(await allThree()).toEqual([true, false, false]);
    });

    it('has no export, as nobody has', async () => {
      expect(await allThree('/uploads/exports/a.zip')).toEqual([
        false,
        false,
        false,
      ]);
    });

    it.each([
      ['profile', 'avatar'],
      ['profile', 'coverThumbnailUrl'],
      ['highlight', 'coverUrl'],
      ['audio', 'url'],
      ['audio', 'thumbnailUrl'],
    ] as const)(
      'has a picture, a cover or the music shown to all, by its own address: %s.%s',
      async (table, column) => {
        const { findMany } = mockPrismaService[table];
        for (const host of ['', 'https://app.example', 'http://api.example.']) {
          findMany.mockResolvedValue([{ [column]: host + FILE }]);
          expect(await allThree()).toEqual([true, true, true]);
        }
        expect(findMany.mock.lastCall?.[0].select).toMatchObject({
          [column]: true,
        });
        findMany.mockResolvedValue([
          { [column]: `https://elsewhere.example${FILE}` },
        ]);
        expect(await allThree()).toEqual([true, false, false]);
      },
    );

    it('has a song of the audio library a draft starts with or plays, as anyone, and may use it', async () => {
      const song = [{ url: `https://app.example${FILE}` }];
      mockPrismaService.audio.findMany.mockResolvedValue(song);
      rows({
        editProject: [{ profileId: 'other', mediaUrl: song[0].url }],
      });
      mockPrismaService.$queryRaw.mockResolvedValue([{ profileId: 'other' }]);
      expect(await allThree()).toEqual([true, true, true]);
      expect(
        await service.mayMemberUse(song[0].url, {
          userId: 'member',
          profileId: SHOP,
          memberRole: 'EDITOR',
        }),
      ).toBe(true);
    });

    it('has the file of a post kept with a host of this server, never with another', async () => {
      // A draft names it too: only a use shown to them opens it.
      const draft = { editProject: [{ profileId: SHOP }] };
      for (const host of ['https://app.example', 'https://api.example']) {
        rows({ ...draft, postMedia: [media({}, `${host}${FILE}`)] });
        expect(await allThree()).toEqual([true, true, true]);
      }
      for (const host of ['https://elsewhere.example', '//elsewhere.example']) {
        rows({ ...draft, postMedia: [media({}, `${host}${FILE}`)] });
        expect(await allThree()).toEqual([true, false, false]);
      }
      // Nor with one alone, though they uploaded the file themselves.
      rows({ editProject: [] });
      mockPrismaService.storedFile.findFirst.mockResolvedValue({ key: FILE });
      expect(await allThree()).toEqual([true, false, false]);
    });

    it('may make something only of a file they may open, however its address is written', async () => {
      const member = {
        userId: 'member',
        profileId: SHOP,
        memberRole: 'EDITOR' as const,
      };
      const written = [FILE, `https://app.example${FILE}?v=1`];
      const mayUse = (address: string) => service.mayMemberUse(address, member);

      for (const address of written) {
        rows({ postMedia: [media()], message: [] });
        expect(await mayUse(address)).toBe(true);
        rows({ postMedia: [], message: [message] });
        expect(await mayUse(address)).toBe(false);
      }
      expect(await mayUse('/uploads/exports/a.zip')).toBe(false);
      expect(await mayUse('/uploads/a%2F%2Fb.jpg')).toBe(false);
      // No file of this server.
      expect(await mayUse(`https://elsewhere.example${FILE}`)).toBe(true);
    });

    it('is refused a file nothing is known to show, which another session has', async () => {
      expect(await allThree()).toEqual([true, false, false]);
    });

    it('has what they uploaded for the Profile and nothing uses yet, never what the owner did', async () => {
      mockPrismaService.storedFile.findFirst.mockResolvedValue({ key: FILE });
      expect(await asked('EDITOR')).toBe(true);
      expect(mockPrismaService.storedFile.findFirst).toHaveBeenLastCalledWith({
        where: {
          key: { in: [FILE] },
          profileId: SHOP,
          // Left by a deletion, nothing says what it was of.
          detachedAt: null,
          // Theirs only: another's, or nobody's, could be a message's.
          uploadedById: 'member',
        },
        select: { key: true },
      });

      await withActions(['comments.answer'], async () => {
        expect(await asked('EDITOR')).toBe(false);
      });
      expect(
        await service.isAccessAllowed(FILE, null, SHOP, undefined, 'EDITOR'),
      ).toBe(false);
    });

    it('is refused everything with a role that is not foreseen', async () => {
      rows({ postMedia: [media()] });
      expect(await asked('GUEST' as Role)).toBe(false);
      expect(mockPrismaService.postMedia.findMany).not.toHaveBeenCalled();
    });

    describe('a file several rows name', () => {
      const aside: Array<[string, Rows]> = [
        ['the cover of a collection', { collection: [{ profileId: SHOP }] }],
        ['the media of a studio draft', { editProject: [{ profileId: SHOP }] }],
      ];

      it.each(aside)(
        'opens with a post, a story, a comment or an archived post, though it is also %s',
        async (_what, closed) => {
          for (const open of [
            { postMedia: [media({ profileId: 'other' })] },
            { postMedia: [media({ archivedAt: ENDED })] },
            { postMedia: [], story: [story()] },
            { story: [], comment: [comment()] },
          ] as Rows[]) {
            rows({ ...closed, ...open });
            expect(await allThree()).toEqual([true, true, true]);
          }
        },
      );

      it.each(aside)(
        'opens as the picture of a Profile, though it is also %s',
        async (_what, closed) => {
          rows(closed);
          mockPrismaService.profile.findMany.mockResolvedValue([
            { avatar: FILE },
          ]);
          expect(await allThree()).toEqual([true, true, true]);
        },
      );

      it.each(aside)(
        'stays closed when it is %s and the address of a post only holds its name',
        async (_what, closed) => {
          rows({
            ...closed,
            postMedia: [
              media({ profileId: 'other' }, `https://elsewhere.example${FILE}`),
            ],
          });
          expect(await allThree()).toEqual([true, false, false]);
        },
      );

      it.each(aside)(
        'stays closed when it is %s and the other row is not for them',
        async (_what, closed) => {
          rows({
            ...closed,
            postMedia: [media({ profileId: 'other', visibility: 'PRIVATE' })],
          });
          expect(await allThree()).toEqual([false, false, false]);

          rows({ postMedia: [media({ moderationStatus: 'HIDDEN' })] });
          await withActions([], async () => {
            expect(await asked('EDITOR')).toBe(false);
          });
        },
      );

      it.each([
        ['a message', { message: [message] }],
        ['a recording not shared', { liveStream: [recording] }],
      ] as Array<[string, Rows]>)(
        'never opens one of %s, though a post they could have published names it',
        async (_what, closed) => {
          rows({ ...closed, postMedia: [media()] });
          mockPrismaService.profile.findMany.mockResolvedValue([
            { avatar: FILE },
          ]);
          expect(await allThree()).toEqual([true, false, false]);
        },
      );

      it('never opens a story of the Profile that ended by a draft that names it too', async () => {
        rows({
          story: [story({ expiresAt: ENDED })],
          editProject: [{ profileId: SHOP }],
        });
        await withActions([], async () => {
          expect(await asked('EDITOR')).toBe(false);
        });
        expect(await asked('EDITOR')).toBe(true);
      });
    });

    it('opens the pieces of a video with the row that names its video or its stream', async () => {
      const video = '3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d';
      const piece = `/uploads/${video}/720p_003.ts`;
      for (const url of [
        `/uploads/${video}.mp4`,
        `/uploads/${video}/master.m3u8`,
      ]) {
        rows({ postMedia: [media({}, url)] });
        expect(await asked('EDITOR', piece)).toBe(true);
      }
      rows({ postMedia: [media({}, `https://elsewhere.example${piece}`)] });
      expect(await asked('EDITOR', piece)).toBe(false);
      rows({ postMedia: [{ ...media(), url: null }] });
      expect(await asked('EDITOR', piece)).toBe(false);
    });

    it('leaves staff what they saw, with no role of a member', async () => {
      rows({ postMedia: [media({ moderationStatus: 'REMOVED' })] });
      expect(await allThree()).toEqual([false, false, false]);
      const staff = async () => true;
      expect(await service.isAccessAllowed(FILE, null, null, staff)).toBe(true);
      rows({ postMedia: [media({ moderationStatus: 'HIDDEN' })] });
      expect(await service.isAccessAllowed(FILE, null, null, staff)).toBe(true);
    });
  });
});
