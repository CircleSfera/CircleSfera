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
import { AuthSessionsService } from '../auth/auth-sessions.service.js';
import { EmailVerifiedGuard } from '../auth/guards/email-verified.guard.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import {
  ACCESS_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE,
} from '../common/config/cookie.config.js';
import {
  BEARER,
  createControllerApp,
  TEST_USER,
} from '../common/testing/http-controller.js';
import { OwnProfilesService } from './own-profiles.service.js';
import { ProfileEditingService } from './profile-editing.service.js';
import { ProfileNamesService } from './profile-names.service.js';
import { ProfilesController } from './profiles.controller.js';
import { ProfilesService } from './profiles.service.js';

describe('ProfilesController', () => {
  let app: INestApplication;

  const mockService = {
    searchProfiles: vi.fn(),
    getMyProfile: vi.fn(),
    getMemberProfile: vi.fn(),
    getMyProfiles: vi.fn(),
    createProfile: vi.fn(),
    switchProfile: vi.fn(),
    checkUsernameAvailability: vi.fn(),
    getProfile: vi.fn(),
    updateProfile: vi.fn(),
    deactivateAccount: vi.fn(),
    deleteAccount: vi.fn(),
  };

  const mockAuthService = {
    switchSessionProfile: vi.fn(),
  };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [ProfilesController],
      providers: [
        { provide: ProfilesService, useValue: mockService },
        { provide: ProfileNamesService, useValue: mockService },
        { provide: ProfileEditingService, useValue: mockService },
        { provide: OwnProfilesService, useValue: mockService },
        { provide: AuthSessionsService, useValue: mockAuthService },
      ],
      guards: [
        { guard: JwtAuthGuard, mode: 'session' },
        { guard: EmailVerifiedGuard, mode: 'allow' },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects own profile without a session', async () => {
    await request(app.getHttpServer()).get('/api/v1/profiles/me').expect(401);
    expect(mockService.getMyProfile).not.toHaveBeenCalled();
  });

  it('refuses a search of profiles without a session', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/profiles/search')
      .query({ q: 'alice' })
      .expect(401);

    expect(mockService.searchProfiles).not.toHaveBeenCalled();
  });

  it('passes the caller profile id when an authenticated viewer searches profiles', async () => {
    mockService.searchProfiles.mockResolvedValue([]);

    await request(app.getHttpServer())
      .get('/api/v1/profiles/search')
      .query({ q: 'alice' })
      .set(BEARER)
      .expect(200);

    expect(mockService.searchProfiles).toHaveBeenCalledWith(
      'alice',
      TEST_USER.profileId,
    );
  });

  it('loads the own profile by the caller profile, and has no referrals', async () => {
    mockService.getMyProfile.mockResolvedValue({ id: 'profile-1' });

    // There are no invite codes or referrals.
    await request(app.getHttpServer())
      .get('/api/v1/profiles/me/referrals')
      .set(BEARER)
      .expect(404);
    await request(app.getHttpServer())
      .get('/api/v1/profiles/me')
      .set(BEARER)
      .expect(200);

    expect(mockService.getMyProfile).toHaveBeenCalledWith(
      TEST_USER.profileId,
      TEST_USER.signInId,
    );
  });

  it('a team administrator edits the Profile, but never changes its kind', async () => {
    mockService.updateProfile.mockResolvedValue({
      id: 'p-shop',
      user: { email: 'owner@shop.example', role: 'USER' },
    });
    mockService.getMemberProfile.mockResolvedValue({
      id: 'p-shop',
      memberRole: 'ADMINISTRATOR',
    });
    const controller = app.get(ProfilesController);
    const admin = {
      ...TEST_USER,
      profileId: 'p-shop',
      memberRole: 'ADMINISTRATOR' as const,
    };

    // The answer is the member view, never the owner's account.
    await expect(
      controller.updateProfile(admin, { bio: 'New bio' } as never),
    ).resolves.toEqual({ id: 'p-shop', memberRole: 'ADMINISTRATOR' });
    expect(mockService.getMemberProfile).toHaveBeenCalledWith(
      'p-shop',
      'ADMINISTRATOR',
    );
    expect(mockService.updateProfile).toHaveBeenCalledWith('p-shop', {
      bio: 'New bio',
    });

    mockService.updateProfile.mockClear();
    await expect(
      controller.updateProfile(admin, { accountType: 'PERSONAL' } as never),
    ).rejects.toMatchObject({ errorCode: 'TEAM_MEMBER_NOT_ALLOWED' });
    expect(mockService.updateProfile).not.toHaveBeenCalled();
  });

  it('a team member gets the Profile as anyone sees it, never the owner account view', async () => {
    mockService.getMemberProfile.mockResolvedValue({ id: 'p-shop' });
    const controller = app.get(ProfilesController);

    const res = await controller.getMyProfile({
      ...TEST_USER,
      profileId: 'p-shop',
      memberRole: 'EDITOR',
    });

    expect(res).toEqual({ id: 'p-shop' });
    expect(mockService.getMemberProfile).toHaveBeenCalledWith(
      'p-shop',
      'EDITOR',
    );
    expect(mockService.getMyProfile).not.toHaveBeenCalled();
  });

  it('loads all profiles for the authenticated user', async () => {
    mockService.getMyProfiles.mockResolvedValue([
      { id: 'profile-1', username: 'alice' },
      { id: 'profile-2', username: 'alice_work' },
    ]);

    const res = await request(app.getHttpServer())
      .get('/api/v1/profiles/my-profiles')
      .set(BEARER)
      .expect(200);

    expect(mockService.getMyProfiles).toHaveBeenCalledWith(TEST_USER.userId);
    expect(res.body).toHaveLength(2);
  });

  it('creates an additional profile under the authenticated user', async () => {
    const dto = { username: 'new_persona', fullName: 'New Persona' };
    mockService.createProfile.mockResolvedValue({
      id: 'profile-3',
      username: 'new_persona',
    });

    const res = await request(app.getHttpServer())
      .post('/api/v1/profiles')
      .set(BEARER)
      .send(dto)
      .expect(201);

    expect(mockService.createProfile).toHaveBeenCalledWith(
      TEST_USER.userId,
      dto,
    );
    expect(res.body.id).toBe('profile-3');
  });

  it('switches the active profile and reissues auth cookies', async () => {
    mockService.switchProfile.mockResolvedValue({
      id: 'profile-2',
      username: 'alice_work',
    });
    mockAuthService.switchSessionProfile.mockResolvedValue({
      accessToken: 'new-access-token',
      refreshToken: 'new-refresh-token',
    });

    const res = await request(app.getHttpServer())
      .post('/api/v1/profiles/switch/profile-2')
      .set(BEARER)
      .set('User-Agent', 'test-agent')
      .set('Cookie', `${REFRESH_TOKEN_COOKIE}=held-token`)
      .expect(201);

    expect(mockService.switchProfile).toHaveBeenCalledWith(
      TEST_USER.userId,
      'profile-2',
    );
    expect(mockAuthService.switchSessionProfile).toHaveBeenCalledWith(
      // The same session, on another Profile.
      expect.objectContaining({
        userId: TEST_USER.userId,
        email: TEST_USER.email,
        sessionId: TEST_USER.sessionId,
        signInId: TEST_USER.signInId,
      }),
      'held-token',
      'profile-2',
      {
        userAgent: 'test-agent',
        // The session records the client address (req.ip is populated by the
        // HTTP adapter even without proxy headers).
        ip: expect.stringMatching(/127\.0\.0\.1$/),
      },
    );
    const rawCookies = res.headers['set-cookie'];
    const cookies: string[] = Array.isArray(rawCookies)
      ? rawCookies
      : typeof rawCookies === 'string'
        ? [rawCookies]
        : [];
    expect(cookies.some((c) => c.includes(ACCESS_TOKEN_COOKIE))).toBe(true);
    expect(cookies.some((c) => c.includes(REFRESH_TOKEN_COOKIE))).toBe(true);
    expect(res.body.message).toBe('Profile switched successfully');
    expect(res.body.profile.id).toBe('profile-2');
  });

  it('checks username availability without a session, but loads no profile without one', async () => {
    mockService.checkUsernameAvailability.mockResolvedValue({
      available: true,
    });

    await request(app.getHttpServer())
      .get('/api/v1/profiles/check-username/alice')
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/profiles/alice')
      .expect(401);

    expect(mockService.checkUsernameAvailability).toHaveBeenCalledWith('alice');
    expect(mockService.getProfile).not.toHaveBeenCalled();
  });

  it('passes the caller profile id when an authenticated viewer loads a public profile', async () => {
    mockService.getProfile.mockResolvedValue({ username: 'alice' });

    await request(app.getHttpServer())
      .get('/api/v1/profiles/alice')
      .set(BEARER)
      .expect(200);

    expect(mockService.getProfile).toHaveBeenCalledWith(
      'alice',
      TEST_USER.profileId,
    );
  });

  it('rejects profile update with a non-whitelisted body field', async () => {
    await request(app.getHttpServer())
      .put('/api/v1/profiles/me')
      .set(BEARER)
      .send({ bio: 'Hello', isPremium: true })
      .expect(400);

    expect(mockService.updateProfile).not.toHaveBeenCalled();
  });

  it('updates the caller profile', async () => {
    const dto = { bio: 'Hello' };
    mockService.updateProfile.mockResolvedValue({ id: 'profile-1' });

    await request(app.getHttpServer())
      .put('/api/v1/profiles/me')
      .set(BEARER)
      .send(dto)
      .expect(200);

    expect(mockService.updateProfile).toHaveBeenCalledWith(
      TEST_USER.profileId,
      dto,
    );
  });

  it('deactivates and deletes as the caller user and profile', async () => {
    mockService.deactivateAccount.mockResolvedValue({ ok: true });
    mockService.deleteAccount.mockResolvedValue({ ok: true });

    await request(app.getHttpServer())
      .post('/api/v1/profiles/me/deactivate')
      .set(BEARER)
      .expect(201);
    await request(app.getHttpServer())
      .delete('/api/v1/profiles/me')
      .set(BEARER)
      .expect(200);

    // Both act on the owning User; the profile id is only for cache keys.
    expect(mockService.deactivateAccount).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.profileId,
    );
    expect(mockService.deleteAccount).toHaveBeenCalledWith(
      TEST_USER.userId,
      TEST_USER.profileId,
    );
  });
});
