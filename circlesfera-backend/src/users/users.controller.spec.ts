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
import { AdminGuard } from '../auth/guards/admin.guard.js';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard.js';
import { EmailVerifiedGuard } from '../auth/guards/email-verified.guard.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { JwtOptionalGuard } from '../auth/guards/jwt-optional.guard.js';
import {
  ADMIN_BEARER,
  BEARER,
  createControllerApp,
  TEST_USER,
} from '../common/testing/http-controller.js';
import { AccountErasureService } from './account-erasure.service.js';
import { DataExportService } from './data-export.service.js';
import { IdentityVerificationService } from './identity-verification.service.js';
import { UserSettingsService } from './user-settings.service.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

describe('UsersController', () => {
  let app: INestApplication;

  const mockUsersService = {
    getSuggestions: vi.fn(),
    deleteUser: vi.fn(),
    scheduleDeletion: vi.fn(),
    cancelScheduledDeletion: vi.fn(),
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
    createIdentitySession: vi.fn(),
    syncIdentitySession: vi.fn(),
    markLegalNoticeSeen: vi.fn(),
  };

  const mockExportService = {
    requestDataExport: vi.fn(),
    getExportHistory: vi.fn(),
    streamDataExport: vi.fn(),
  };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [UsersController],
      providers: [
        { provide: UsersService, useValue: mockUsersService },
        { provide: AccountErasureService, useValue: mockUsersService },
        { provide: UserSettingsService, useValue: mockUsersService },
        { provide: IdentityVerificationService, useValue: mockUsersService },
        { provide: DataExportService, useValue: mockExportService },
      ],
      guards: [
        { guard: JwtAuthGuard, mode: 'session' },
        { guard: JwtOptionalGuard, mode: 'optional' },
        { guard: EmailVerifiedGuard, mode: 'allow' },
        { guard: AdminJwtAuthGuard, mode: 'admin' },
        { guard: AdminGuard, mode: 'allow' },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects settings without a session', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/users/me/settings')
      .expect(401);

    expect(mockUsersService.getSettings).not.toHaveBeenCalled();
  });

  it('loads suggestions as the caller userId with default and parsed limit', async () => {
    mockUsersService.getSuggestions.mockResolvedValue([]);

    await request(app.getHttpServer())
      .get('/api/v1/users/suggestions')
      .set(BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/users/suggestions')
      .query({ limit: 5 })
      .set(BEARER)
      .expect(200);

    expect(mockUsersService.getSuggestions).toHaveBeenNthCalledWith(
      1,
      TEST_USER.userId,
      10,
    );
    expect(mockUsersService.getSuggestions).toHaveBeenNthCalledWith(
      2,
      TEST_USER.userId,
      5,
    );
  });

  it.each([
    ['500', 30],
    ['0', 1],
    ['-4', 1],
    ['many', 10],
  ])(
    'asks for between one and thirty people: %s gives %i',
    async (limit, count) => {
      mockUsersService.getSuggestions.mockResolvedValue([]);

      await request(app.getHttpServer())
        .get('/api/v1/users/suggestions')
        .query({ limit })
        .set(BEARER)
        .expect(200);

      expect(mockUsersService.getSuggestions).toHaveBeenLastCalledWith(
        TEST_USER.userId,
        count,
      );
    },
  );

  // A ban here skipped the appeal window, the audit log, the cached profile
  // and the email. Staff ban only through admin/users/:id/ban.
  it.each(['ban', 'unban'])(
    'has no users/:id/%s, even for a staff session',
    async (action) => {
      await request(app.getHttpServer())
        .patch(`/api/v1/users/user-2/${action}`)
        .set(ADMIN_BEARER)
        .expect(404);
    },
  );

  it('requests and lists GDPR exports as the caller userId', async () => {
    mockExportService.requestDataExport.mockResolvedValue({ id: 'export-1' });
    mockExportService.getExportHistory.mockResolvedValue([]);

    await request(app.getHttpServer())
      .get('/api/v1/users/gdpr/export')
      .set(BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/users/gdpr/exports')
      .set(BEARER)
      .expect(200);

    expect(mockExportService.requestDataExport).toHaveBeenCalledWith(
      TEST_USER.userId,
    );
    expect(mockExportService.getExportHistory).toHaveBeenCalledWith(
      TEST_USER.userId,
    );
  });

  it('downloads GDPR export as the caller userId or with signed token', async () => {
    mockExportService.streamDataExport.mockImplementation(
      async (_id, _userId, _token, res) => {
        res.status(200).send('mock-zip-content');
      },
    );

    await request(app.getHttpServer())
      .get('/api/v1/users/gdpr/exports/export-1/download')
      .set(BEARER)
      .expect(200);

    expect(mockExportService.streamDataExport).toHaveBeenLastCalledWith(
      'export-1',
      TEST_USER.userId,
      undefined,
      expect.anything(),
    );

    await request(app.getHttpServer())
      .get(
        '/api/v1/users/gdpr/exports/export-1/download?token=signed-token-123',
      )
      .expect(200);

    expect(mockExportService.streamDataExport).toHaveBeenLastCalledWith(
      'export-1',
      undefined,
      'signed-token-123',
      expect.anything(),
    );
  });

  it('never hard-deletes from gdpr/account: it schedules the 30-day deletion', async () => {
    const when = new Date('2026-10-27T00:00:00.000Z');
    mockUsersService.scheduleDeletion.mockResolvedValue(when);

    const res = await request(app.getHttpServer())
      .delete('/api/v1/users/gdpr/account')
      .set(BEARER)
      .expect(200);

    expect(mockUsersService.deleteUser).not.toHaveBeenCalled();
    expect(mockUsersService.scheduleDeletion).toHaveBeenCalledWith(
      TEST_USER.userId,
    );
    expect(res.body).toMatchObject({
      success: true,
      scheduled_deletion_at: when.toISOString(),
    });
  });

  it('schedules and cancels deletion as the caller userId', async () => {
    const when = new Date('2026-10-04T00:00:00.000Z');
    mockUsersService.scheduleDeletion.mockResolvedValue(when);
    mockUsersService.cancelScheduledDeletion.mockResolvedValue({ ok: true });

    const scheduled = await request(app.getHttpServer())
      .delete('/api/v1/users/me')
      .set(BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/users/me/restore')
      .set(BEARER)
      .expect(201);

    expect(mockUsersService.scheduleDeletion).toHaveBeenCalledWith(
      TEST_USER.userId,
    );
    expect(mockUsersService.cancelScheduledDeletion).toHaveBeenCalledWith(
      TEST_USER.userId,
    );
    expect(scheduled.body).toEqual({
      success: true,
      message: 'Account scheduled for deletion',
      scheduled_deletion_at: when.toISOString(),
    });
  });

  it('records the legal notice as seen only for a session, as the caller userId', async () => {
    mockUsersService.markLegalNoticeSeen.mockResolvedValue({
      legalNoticeSeenVersion: '2026-12-27',
      legalNoticeSeen: '2026-12-27#2',
    });

    await request(app.getHttpServer())
      .post('/api/v1/users/me/legal-notice-seen')
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/users/me/legal-notice-seen')
      .set(ADMIN_BEARER)
      .expect(401);
    expect(mockUsersService.markLegalNoticeSeen).not.toHaveBeenCalled();

    const res = await request(app.getHttpServer())
      .post('/api/v1/users/me/legal-notice-seen')
      .set(BEARER)
      .send({ seen: '2026-12-27#2' })
      .expect(200);

    expect(mockUsersService.markLegalNoticeSeen).toHaveBeenCalledWith(
      TEST_USER.userId,
      '2026-12-27#2',
    );
    expect(res.body).toEqual({
      legalNoticeSeenVersion: '2026-12-27',
      legalNoticeSeen: '2026-12-27#2',
    });
  });

  // An old app bundle sends no body: which notice it showed is not known.
  it('passes no revision when the app says nothing, and refuses a notice it does not know', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/users/me/legal-notice-seen')
      .set(BEARER)
      .expect(200);
    expect(mockUsersService.markLegalNoticeSeen).toHaveBeenLastCalledWith(
      TEST_USER.userId,
      undefined,
    );

    mockUsersService.markLegalNoticeSeen.mockClear();
    for (const seen of ['2026-12-27#9', '2027-01-01', '', null, 2]) {
      await request(app.getHttpServer())
        .post('/api/v1/users/me/legal-notice-seen')
        .set(BEARER)
        .send({ seen })
        .expect(400);
    }
    expect(mockUsersService.markLegalNoticeSeen).not.toHaveBeenCalled();
  });

  it('rejects settings update with a non-whitelisted body field', async () => {
    await request(app.getHttpServer())
      .put('/api/v1/users/me/settings')
      .set(BEARER)
      .send({ privacyLevel: 'FOLLOWERS', role: 'ADMIN' })
      .expect(400);

    expect(mockUsersService.updateSettings).not.toHaveBeenCalled();
  });

  // A setting is a column that cannot be empty: null used to reach the
  // database and answer 500. It is refused before the service runs; only
  // the country may be null (back to the country of the network).
  it('refuses null for a setting, and takes it for the country', async () => {
    for (const field of ['postsInSearchEngines', 'pushLikes', 'tagsFrom']) {
      await request(app.getHttpServer())
        .put('/api/v1/users/me/settings')
        .set(BEARER)
        .send({ [field]: null })
        .expect(400);
    }
    expect(mockUsersService.updateSettings).not.toHaveBeenCalled();

    mockUsersService.updateSettings.mockResolvedValue({});
    await request(app.getHttpServer())
      .put('/api/v1/users/me/settings')
      .set(BEARER)
      .send({ country: null })
      .expect(200);
  });

  it('reads and updates settings as the caller userId', async () => {
    const dto = { privacyLevel: 'FOLLOWERS' };
    mockUsersService.getSettings.mockResolvedValue({});
    mockUsersService.updateSettings.mockResolvedValue({});

    await request(app.getHttpServer())
      .get('/api/v1/users/me/settings')
      .set(BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .put('/api/v1/users/me/settings')
      .set(BEARER)
      .send(dto)
      .expect(200);

    // The private choice and the push switch are those of the session's
    // Profile, so the Profile travels with the person.
    expect(mockUsersService.getSettings).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.profileId,
    );
    expect(mockUsersService.updateSettings).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.profileId,
      dto,
    );
  });

  it('starts identity verification as the caller userId, back to the page of the app it was asked from', async () => {
    mockUsersService.createIdentitySession.mockResolvedValue({
      url: 'https://example.com/verify',
    });

    await request(app.getHttpServer())
      .post('/api/v1/users/identity-session')
      .set(BEARER)
      .send({ returnUrl: 'http://localhost:5173/pricing?plan=verified' })
      .expect(201);

    expect(mockUsersService.createIdentitySession).toHaveBeenCalledWith(
      TEST_USER.userId,
      'http://localhost:5173/pricing?plan=verified',
    );
  });

  it.each([
    ['another site', 'https://example.com/return'],
    ['no address', 'not a url'],
    ['a script', 'javascript:alert(1)'],
  ])(
    'sends the person back to the account page, never to %s',
    async (_case, returnUrl) => {
      mockUsersService.createIdentitySession.mockResolvedValue({
        url: 'https://example.com/verify',
      });

      await request(app.getHttpServer())
        .post('/api/v1/users/identity-session')
        .set(BEARER)
        .send({ returnUrl })
        .expect(201);

      expect(mockUsersService.createIdentitySession).toHaveBeenCalledWith(
        TEST_USER.userId,
        `${process.env.FRONTEND_URL || 'http://localhost:5173'}/accounts/account`,
      );
    },
  );

  it('starts identity verification with the frontend account fallback', async () => {
    mockUsersService.createIdentitySession.mockResolvedValue({
      url: 'https://example.com/verify',
    });
    const fallback = `${
      process.env.FRONTEND_URL || 'http://localhost:5173'
    }/accounts/account`;

    await request(app.getHttpServer())
      .post('/api/v1/users/identity-session')
      .set(BEARER)
      .send({})
      .expect(201);

    expect(mockUsersService.createIdentitySession).toHaveBeenCalledWith(
      TEST_USER.userId,
      fallback,
    );
  });

  it('syncs identity verification as the caller userId', async () => {
    mockUsersService.syncIdentitySession.mockResolvedValue({ status: 'ok' });

    await request(app.getHttpServer())
      .post('/api/v1/users/identity-session/sync')
      .set(BEARER)
      .expect(201);

    expect(mockUsersService.syncIdentitySession).toHaveBeenCalledWith(
      TEST_USER.userId,
    );
  });
});
