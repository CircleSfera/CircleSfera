import type { INestApplication } from '@nestjs/common';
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
import { JwtOptionalGuard } from '../auth/guards/jwt-optional.guard.js';
import {
  BEARER,
  createControllerApp,
  TEST_ADMIN,
} from '../common/testing/http-controller.js';
import { MediaController } from './media.controller.js';
import { MediaAuthService } from './media-auth.service.js';
import { MediaStaffViewerService } from './media-staff-viewer.service.js';

describe('MediaController (HTTP integration)', () => {
  let app: INestApplication;

  const mockMediaAuthService = {
    isAccessAllowed: vi.fn(),
  };
  const mockStaffViewer = {
    session: vi.fn(),
    moderatesContent: vi.fn(),
  };
  const STAFF_COOKIE = 'admin_access_token=staff-token';

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [MediaController],
      providers: [
        { provide: MediaAuthService, useValue: mockMediaAuthService },
        { provide: MediaStaffViewerService, useValue: mockStaffViewer },
      ],
      guards: [{ guard: JwtOptionalGuard, mode: 'optional' }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    mockMediaAuthService.isAccessAllowed.mockResolvedValue(true);
    mockStaffViewer.session.mockResolvedValue(null);
    mockStaffViewer.moderatesContent.mockReturnValue(false);
  });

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
        'user-1',
        'profile-1',
        expect.any(Function),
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
        'user-1',
        'profile-1',
        expect.any(Function),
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
      );
    });

    it('asks whether staff moderate content only through the check it hands over, reading the staff session once', async () => {
      mockStaffViewer.session.mockResolvedValue(TEST_ADMIN);
      mockStaffViewer.moderatesContent.mockReturnValue(true);
      mockMediaAuthService.isAccessAllowed.mockImplementationOnce(
        async (
          _uri: string,
          _user: string | null,
          _profile: string | null,
          isStaff: () => Promise<boolean>,
        ) => isStaff(),
      );

      await request(app.getHttpServer())
        .get('/api/v1/media/auth-check')
        .set('Cookie', [STAFF_COOKIE])
        .set('x-original-uri', '/uploads/removed.jpg')
        .expect(204);

      expect(mockStaffViewer.session).toHaveBeenCalledTimes(1);
      expect(mockStaffViewer.moderatesContent).toHaveBeenCalledWith(TEST_ADMIN);
    });

    it("reads the staff session for a removed file asked with a person's session", async () => {
      mockMediaAuthService.isAccessAllowed.mockImplementationOnce(
        async (
          _uri: string,
          _user: string | null,
          _profile: string | null,
          isStaff: () => Promise<boolean>,
        ) => isStaff(),
      );

      await request(app.getHttpServer())
        .get('/api/v1/media/auth-check')
        .set(BEARER)
        .set('x-original-uri', '/uploads/removed.jpg')
        .expect(403);

      expect(mockStaffViewer.session).toHaveBeenCalledTimes(1);
      expect(mockStaffViewer.moderatesContent).toHaveBeenCalledWith(null);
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
});
