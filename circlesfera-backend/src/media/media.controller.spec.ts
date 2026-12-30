import { type INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { CurrentUserData } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { JwtOptionalGuard } from '../auth/guards/jwt-optional.guard.js';
import { AccountStateService } from '../auth/services/account-state.service.js';
import {
  BEARER,
  createControllerApp,
  TEST_ADMIN,
  TEST_USER,
} from '../common/testing/http-controller.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MediaController } from './media.controller.js';
import { MediaAuthService } from './media-auth.service.js';
import { MediaGrantService } from './media-grant.service.js';
import { MediaStaffViewerService } from './media-staff-viewer.service.js';

describe('MediaController (HTTP integration)', () => {
  let app: INestApplication;

  const mockMediaAuthService = {
    isAccessAllowed: vi.fn(),
    isPathAllowed: vi.fn(),
  };
  const mockStaffViewer = {
    session: vi.fn(),
    moderates: vi.fn(),
  };
  // What a grant's viewer is checked against: the account, its Profiles,
  // its team memberships and its sign-ins.
  const mockPrisma = {
    user: { findUnique: vi.fn() },
    profile: { findMany: vi.fn() },
    profileMember: { findUnique: vi.fn() },
    signIn: { findFirst: vi.fn() },
  };
  const STAFF_COOKIE = 'admin_access_token=staff-token';

  // The session's ids are UUIDs, as the database writes them.
  const VIEWER: CurrentUserData = {
    ...TEST_USER,
    userId: '0b8f6a52-3c1d-4e7a-9f20-1a2b3c4d5e6f',
    profileId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
    signInId: '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b',
  };

  const appFor = (user: CurrentUserData) =>
    createControllerApp({
      controllers: [MediaController],
      providers: [
        { provide: MediaAuthService, useValue: mockMediaAuthService },
        { provide: MediaStaffViewerService, useValue: mockStaffViewer },
        MediaGrantService,
        AccountStateService,
        { provide: PrismaService, useValue: mockPrisma },
        {
          provide: ConfigService,
          useValue: { get: () => 'a-session-secret-for-tests' },
        },
      ],
      guards: [
        { guard: JwtOptionalGuard, mode: 'optional' },
        { guard: JwtAuthGuard, mode: 'session' },
      ],
      user,
    });

  beforeAll(async () => {
    app = await appFor(VIEWER);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    mockMediaAuthService.isAccessAllowed.mockResolvedValue(true);
    mockMediaAuthService.isPathAllowed.mockResolvedValue(true);
    mockStaffViewer.session.mockResolvedValue(null);
    mockStaffViewer.moderates.mockReturnValue(false);
    mockPrisma.user.findUnique.mockResolvedValue({
      id: VIEWER.userId,
      isActive: true,
      isRootBanned: false,
      rootBanReason: null,
      deletedAt: null,
      scheduledDeletionAt: null,
    });
    mockPrisma.profile.findMany.mockResolvedValue([
      { id: VIEWER.profileId, isAccountBanned: false, suspendedUntil: null },
    ]);
    mockPrisma.profileMember.findUnique.mockResolvedValue(null);
    mockPrisma.signIn.findFirst.mockResolvedValue({ id: VIEWER.signInId });
  });

  // The granted address of each path, as the session asks for it.
  async function grantedUrls(paths: string[]): Promise<Record<string, string>> {
    const res = await request(app.getHttpServer())
      .post('/api/v1/media/grants')
      .set(BEARER)
      .send({ paths })
      .expect(200);
    return res.body.urls;
  }

  // The proxy's check of an address, with no cookie: as a native app asks
  // for a file.
  const check = (uri: string) =>
    request(app.getHttpServer())
      .get('/api/v1/media/auth-check')
      .set('x-original-uri', uri);

  describe('authCheck', () => {
    it('refuses a request without a session before any file is looked up, whatever the file', async () => {
      for (const file of [
        '/uploads/public-post.jpg',
        '/uploads/avatar.jpg',
        '',
      ]) {
        await request(app.getHttpServer())
          .get('/api/v1/media/auth-check')
          .set('x-original-uri', file)
          .expect(403);
      }

      expect(mockMediaAuthService.isAccessAllowed).not.toHaveBeenCalled();
    });

    it('refuses a request whose staff cookie is no staff session', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/media/auth-check')
        .set('Cookie', [STAFF_COOKIE])
        .set('x-original-uri', '/uploads/public-post.jpg')
        .expect(403);

      expect(mockStaffViewer.session).toHaveBeenCalledTimes(1);
      expect(mockMediaAuthService.isAccessAllowed).not.toHaveBeenCalled();
    });

    it("lets the file's own rules decide for a person's session", async () => {
      await request(app.getHttpServer())
        .get('/api/v1/media/auth-check')
        .set(BEARER)
        .set('x-original-uri', '/uploads/posts/img.jpg')
        .expect(204);

      expect(mockMediaAuthService.isAccessAllowed).toHaveBeenCalledWith(
        '/uploads/posts/img.jpg',
        VIEWER.userId,
        VIEWER.profileId,
        expect.any(Function),
        null,
      );
      // A person's session lets the request in without reading staff's.
      expect(mockStaffViewer.session).not.toHaveBeenCalled();
    });

    it('answers no header as an empty path', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/media/auth-check')
        .set(BEARER)
        .expect(204);

      expect(mockMediaAuthService.isAccessAllowed).toHaveBeenCalledWith(
        '',
        VIEWER.userId,
        VIEWER.profileId,
        expect.any(Function),
        null,
      );
    });

    it("lets a staff session in with no person's session, and the file's own rules decide", async () => {
      mockStaffViewer.session.mockResolvedValue(TEST_ADMIN);

      await request(app.getHttpServer())
        .get('/api/v1/media/auth-check')
        .set('Cookie', [STAFF_COOKIE])
        .set('x-original-uri', '/uploads/avatar.jpg')
        .expect(204);

      expect(mockMediaAuthService.isAccessAllowed).toHaveBeenCalledWith(
        '/uploads/avatar.jpg',
        null,
        null,
        expect.any(Function),
        null,
      );
    });

    it('asks whether staff moderate content only through the check it hands over, reading the staff session once', async () => {
      mockStaffViewer.session.mockResolvedValue(TEST_ADMIN);
      mockStaffViewer.moderates.mockReturnValue(true);
      mockMediaAuthService.isAccessAllowed.mockImplementationOnce(
        async (
          _uri: string,
          _user: string | null,
          _profile: string | null,
          isStaff: (what: 'content') => Promise<boolean>,
        ) => isStaff('content'),
      );

      await request(app.getHttpServer())
        .get('/api/v1/media/auth-check')
        .set('Cookie', [STAFF_COOKIE])
        .set('x-original-uri', '/uploads/removed.jpg')
        .expect(204);

      expect(mockStaffViewer.session).toHaveBeenCalledTimes(1);
      expect(mockStaffViewer.moderates).toHaveBeenCalledWith(
        TEST_ADMIN,
        'content',
      );
    });

    it("reads the staff session for a removed file asked with a person's session", async () => {
      mockMediaAuthService.isAccessAllowed.mockImplementationOnce(
        async (
          _uri: string,
          _user: string | null,
          _profile: string | null,
          isStaff: (what: 'content') => Promise<boolean>,
        ) => isStaff('content'),
      );

      await request(app.getHttpServer())
        .get('/api/v1/media/auth-check')
        .set(BEARER)
        .set('x-original-uri', '/uploads/removed.jpg')
        .expect(403);

      expect(mockStaffViewer.session).toHaveBeenCalledTimes(1);
      expect(mockStaffViewer.moderates).toHaveBeenCalledWith(null, 'content');
    });

    it('returns 403 when access is denied', async () => {
      mockMediaAuthService.isAccessAllowed.mockResolvedValueOnce(false);

      await request(app.getHttpServer())
        .get('/api/v1/media/auth-check')
        .set(BEARER)
        .set('x-original-uri', '/uploads/private/doc.pdf')
        .expect(403);
    });

    it('serves no teaser of a post any more', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/media/teaser/media-1/master.m3u8')
        .expect(404);
    });
  });

  describe('authCheck with a grant in the address', () => {
    it("lets the file's own rules decide for the grant's viewer, with no cookie", async () => {
      const urls = await grantedUrls(['/uploads/posts/a.jpg']);

      await check(urls['/uploads/posts/a.jpg']).expect(204);

      expect(mockMediaAuthService.isPathAllowed).toHaveBeenCalledWith(
        'posts/a.jpg',
        VIEWER.userId,
        VIEWER.profileId,
        undefined,
        null,
      );
      expect(mockMediaAuthService.isAccessAllowed).not.toHaveBeenCalled();
      expect(mockStaffViewer.session).not.toHaveBeenCalled();
    });

    it("refuses a granted file the file's own rules refuse its viewer", async () => {
      const urls = await grantedUrls(['/uploads/posts/a.jpg']);
      mockMediaAuthService.isPathAllowed.mockResolvedValueOnce(false);

      await check(urls['/uploads/posts/a.jpg']).expect(403);
    });

    it('refuses the grant of one file for another', async () => {
      const urls = await grantedUrls(['/uploads/posts/a.jpg']);

      await check(
        urls['/uploads/posts/a.jpg'].replace('posts/a.jpg', 'posts/b.jpg'),
      ).expect(403);
      expect(mockMediaAuthService.isPathAllowed).not.toHaveBeenCalled();
    });

    it("lets the grant of a playlist cover the segments of its video's stream folder", async () => {
      const folder = '3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d';
      const urls = await grantedUrls([`/uploads/${folder}/master.m3u8`]);

      await check(
        urls[`/uploads/${folder}/master.m3u8`].replace(
          'master.m3u8',
          '720p_003.ts',
        ),
      ).expect(204);
      expect(mockMediaAuthService.isPathAllowed).toHaveBeenCalledWith(
        `${folder}/720p_003.ts`,
        VIEWER.userId,
        VIEWER.profileId,
        undefined,
        null,
      );
    });

    it('refuses a bad grant even with a session cookie, which plays no part', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/media/auth-check')
        .set(BEARER)
        .set('Cookie', ['access_token=session', STAFF_COOKIE])
        .set('x-original-uri', '/uploads/g/not-a-grant/posts/a.jpg')
        .expect(403);

      expect(mockMediaAuthService.isAccessAllowed).not.toHaveBeenCalled();
      expect(mockMediaAuthService.isPathAllowed).not.toHaveBeenCalled();
      expect(mockStaffViewer.session).not.toHaveBeenCalled();
    });

    it('refuses a grant with no file after it', async () => {
      const urls = await grantedUrls(['/uploads/posts/a.jpg']);
      const token = urls['/uploads/posts/a.jpg'].split('/')[3];

      await check(`/uploads/g/${token}`).expect(403);
      await check(`/uploads/g/${token}/`).expect(403);
      expect(mockMediaAuthService.isPathAllowed).not.toHaveBeenCalled();
      expect(mockMediaAuthService.isAccessAllowed).not.toHaveBeenCalled();
    });

    it.each(['%0A', '%00', '%7F', '%0D'])(
      'refuses a granted address ending in %s, which the proxy may read without it',
      async (encoded) => {
        // A grant for the path with the character, as if one had been issued.
        const decoded = decodeURIComponent(encoded);
        const token = app.get(MediaGrantService).issue(
          {
            userId: VIEWER.userId,
            profileId: VIEWER.profileId,
            signInId: VIEWER.signInId ?? '',
          },
          `posts/a.jpg${decoded}`,
        );

        await check(`/uploads/g/${token}/posts/a.jpg${encoded}`).expect(403);
        // With a session, the address is no canonical one either.
        await request(app.getHttpServer())
          .get('/api/v1/media/auth-check')
          .set(BEARER)
          .set('x-original-uri', `/uploads/g/${token}/posts/a.jpg${encoded}`)
          .expect(204);
        expect(mockMediaAuthService.isPathAllowed).not.toHaveBeenCalled();
        expect(mockMediaAuthService.isAccessAllowed).toHaveBeenCalledWith(
          `/uploads/g/${token}/posts/a.jpg${encoded}`,
          VIEWER.userId,
          VIEWER.profileId,
          expect.any(Function),
          null,
        );
      },
    );

    it('writes no grant to the log of a refused address', async () => {
      const urls = await grantedUrls(['/uploads/posts/a.jpg']);
      const token = urls['/uploads/posts/a.jpg'].split('/')[3];
      const debug = vi
        .spyOn(Logger.prototype, 'debug')
        .mockImplementation(() => {});
      mockMediaAuthService.isAccessAllowed.mockResolvedValue(false);
      try {
        await request(app.getHttpServer())
          .get('/api/v1/media/auth-check')
          .set(BEARER)
          .set('x-original-uri', `/uploads/g/${token}/./posts/a.jpg`)
          .expect(403);
        await check(
          `/uploads/g/${token}/posts/b.jpg`.replace('/g/', '/%67/'),
        ).expect(403);

        expect(debug).toHaveBeenCalledTimes(2);
        for (const [message] of debug.mock.calls) {
          expect(String(message)).not.toContain(token);
        }
      } finally {
        debug.mockRestore();
      }
    });

    it('reads an encoded grant prefix as the grant form, as the proxy does', async () => {
      const urls = await grantedUrls(['/uploads/posts/a.jpg']);
      const encoded = urls['/uploads/posts/a.jpg'].replace(
        '/uploads/g/',
        '/uploads/%67/',
      );

      await check(encoded).expect(204);
      expect(mockMediaAuthService.isPathAllowed).toHaveBeenCalledWith(
        'posts/a.jpg',
        VIEWER.userId,
        VIEWER.profileId,
        undefined,
        null,
      );
      expect(mockMediaAuthService.isAccessAllowed).not.toHaveBeenCalled();
    });

    it.each([
      [
        'whose account is deactivated',
        () =>
          mockPrisma.user.findUnique.mockResolvedValue({
            id: VIEWER.userId,
            isActive: false,
          }),
      ],
      [
        'whose account is gone',
        () => mockPrisma.user.findUnique.mockResolvedValue(null),
      ],
      [
        'whose Profile is banned',
        () =>
          mockPrisma.profile.findMany.mockResolvedValue([
            { id: VIEWER.profileId, isAccountBanned: true },
          ]),
      ],
      [
        'whose sign-in is gone',
        () => mockPrisma.signIn.findFirst.mockResolvedValue(null),
      ],
      [
        'whose Profile no longer resolves for the session',
        () =>
          mockPrisma.profile.findMany.mockResolvedValue([
            {
              id: 'c4d5e6f7-a8b9-4c0d-9e1f-2a3b4c5d6e7f',
              isAccountBanned: false,
            },
          ]),
      ],
    ])('refuses the grant of a viewer %s', async (_case, arrange) => {
      const urls = await grantedUrls(['/uploads/posts/a.jpg']);
      arrange();

      await check(urls['/uploads/posts/a.jpg']).expect(403);
      expect(mockMediaAuthService.isPathAllowed).not.toHaveBeenCalled();
    });

    it("looks the sign-in up inside the grant's account", async () => {
      const urls = await grantedUrls(['/uploads/posts/a.jpg']);

      await check(urls['/uploads/posts/a.jpg']).expect(204);
      expect(mockPrisma.signIn.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: VIEWER.signInId, userId: VIEWER.userId },
        }),
      );
    });
  });

  // The session names the Profile they work on, and is the member's own.
  describe('a team member', () => {
    const MEMBER: CurrentUserData = { ...VIEWER, memberRole: 'EDITOR' };
    // What the member has of their own, and on the Profile of the session.
    const member = (row: { status: string; role: string } | null) => {
      mockPrisma.profile.findMany.mockResolvedValue([
        {
          id: 'c4d5e6f7-a8b9-4c0d-9e1f-2a3b4c5d6e7f',
          isAccountBanned: false,
          suspendedUntil: null,
        },
      ]);
      mockPrisma.profileMember.findUnique.mockResolvedValue(
        row && {
          ...row,
          profile: {
            id: VIEWER.profileId,
            isAccountBanned: false,
            suspendedUntil: null,
          },
        },
      );
    };
    let asMember: INestApplication;

    beforeAll(async () => {
      asMember = await appFor(MEMBER);
    });

    afterAll(async () => {
      await asMember.close();
    });

    const grantOf = async (path: string): Promise<string> =>
      (
        await request(asMember.getHttpServer())
          .post('/api/v1/media/grants')
          .set(BEARER)
          .send({ paths: [path] })
          .expect(200)
      ).body.urls[path];

    it("has the file's own rules decide with the role of the session", async () => {
      await request(asMember.getHttpServer())
        .get('/api/v1/media/auth-check')
        .set(BEARER)
        .set('x-original-uri', '/uploads/a.jpg')
        .expect(204);

      expect(mockMediaAuthService.isAccessAllowed).toHaveBeenCalledWith(
        '/uploads/a.jpg',
        VIEWER.userId,
        VIEWER.profileId,
        expect.any(Function),
        'EDITOR',
      );
    });

    it('is granted a file for the role they have at each use', async () => {
      const url = await grantOf('/uploads/a.jpg');

      for (const role of ['EDITOR', 'ADMINISTRATOR']) {
        member({ status: 'ACTIVE', role });
        await check(url).expect(204);
        expect(mockMediaAuthService.isPathAllowed).toHaveBeenLastCalledWith(
          'a.jpg',
          VIEWER.userId,
          VIEWER.profileId,
          undefined,
          role,
        );
      }
    });

    it.each(['INVITED', 'PAUSED', 'DECLINED', 'REMOVED', null])(
      'loses the grant on hand as soon as their membership is %s',
      async (status) => {
        const url = await grantOf('/uploads/a.jpg');
        member(status === null ? null : { status, role: 'EDITOR' });

        await check(url).expect(403);
        expect(mockMediaAuthService.isPathAllowed).not.toHaveBeenCalled();
      },
    );
  });

  describe('createGrants', () => {
    it('answers a granted address for each path, which the check then accepts', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/media/grants')
        .set(BEARER)
        .send({ paths: ['/uploads/posts/a b.jpg', '/uploads/avatar.jpg'] })
        .expect(200);

      expect(Object.keys(res.body.urls)).toEqual([
        '/uploads/posts/a b.jpg',
        '/uploads/avatar.jpg',
      ]);
      expect(res.body.urls['/uploads/posts/a b.jpg']).toMatch(
        /^\/uploads\/g\/[A-Za-z0-9_-]+\/posts\/a%20b\.jpg$/,
      );
      expect(new Date(res.body.expiresAt).getTime()).toBeGreaterThan(
        Date.now() + 9 * 60_000,
      );

      await check(res.body.urls['/uploads/posts/a b.jpg']).expect(204);
      expect(mockMediaAuthService.isPathAllowed).toHaveBeenCalledWith(
        'posts/a b.jpg',
        VIEWER.userId,
        VIEWER.profileId,
        undefined,
        null,
      );
    });

    it('leaves out a path that cannot be granted', async () => {
      const urls = await grantedUrls([
        '/uploads/posts/a.jpg',
        '/uploads/./posts/a.jpg',
        '/uploads//posts/a.jpg',
        '/uploads/posts/%E0.jpg',
        '/uploads/g/abc/posts/a.jpg',
        '/uploads/%67/abc/posts/a.jpg',
        '/uploads/exports/archive.zip',
        'posts/a.jpg',
        'https://elsewhere.example/uploads/posts/a.jpg',
      ]);

      expect(Object.keys(urls)).toEqual(['/uploads/posts/a.jpg']);
    });

    it('leaves out a path with a control character or a lone surrogate, without failing', async () => {
      const urls = await grantedUrls([
        '/uploads/posts/a.jpg',
        '/uploads/posts/a.jpg%0A',
        '/uploads/posts/a.jpg\n',
        '/uploads/posts/a.jpg%00',
        '/uploads/posts/a.jpg%7F',
        '/uploads/\ud800.jpg',
        '/uploads/posts/a\udfff.jpg',
      ]);

      expect(Object.keys(urls)).toEqual(['/uploads/posts/a.jpg']);
    });

    it('checks no file when granting: the check runs on every use', async () => {
      await grantedUrls(['/uploads/posts/a.jpg']);

      expect(mockMediaAuthService.isPathAllowed).not.toHaveBeenCalled();
      expect(mockMediaAuthService.isAccessAllowed).not.toHaveBeenCalled();
    });

    it('refuses more than 100 paths, none, and a path over 1024 characters', async () => {
      for (const paths of [
        Array.from({ length: 101 }, (_, i) => `/uploads/${i}.jpg`),
        [],
        [`/uploads/${'a'.repeat(1020)}.jpg`],
        [42],
      ]) {
        await request(app.getHttpServer())
          .post('/api/v1/media/grants')
          .set(BEARER)
          .send({ paths })
          .expect(400);
      }
      await request(app.getHttpServer())
        .post('/api/v1/media/grants')
        .set(BEARER)
        .send({
          paths: Array.from({ length: 100 }, (_, i) => `/uploads/${i}.jpg`),
        })
        .expect(200);
    });

    it('needs a session', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/media/grants')
        .send({ paths: ['/uploads/posts/a.jpg'] })
        .expect(401);
    });

    it('refuses a session with no Profile', async () => {
      const noProfile = await appFor({ ...VIEWER, profileId: '' });
      try {
        await request(noProfile.getHttpServer())
          .post('/api/v1/media/grants')
          .set(BEARER)
          .send({ paths: ['/uploads/posts/a.jpg'] })
          .expect(403);
      } finally {
        await noProfile.close();
      }
    });
  });
});
