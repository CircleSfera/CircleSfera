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
import { OwnershipGuard } from '../auth/guards/ownership.guard.js';
import {
  ADMIN_BEARER,
  BEARER,
  createControllerApp,
  TEST_USER,
} from '../common/testing/http-controller.js';
import { PostCollaboratorsService } from './post-collaborators.service.js';
import { PostWhyService } from './post-why.service.js';
import { PostsController } from './posts.controller.js';
import { PostsService } from './posts.service.js';

describe('PostsController', () => {
  let app: INestApplication;

  const mockService = {
    create: vi.fn(),
    findAll: vi.fn(),
    getFramesFeed: vi.fn(),
    findByUser: vi.fn(),
    getTaggedPosts: vi.fn(),
    getByTag: vi.fn(),
    findOne: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    adminRemove: vi.fn(),
    pinToProfile: vi.fn(),
    unpinFromProfile: vi.fn(),
  };
  const mockWhy = { why: vi.fn() };
  const mockCollaborators = {
    get: vi.fn(),
    invite: vi.fn(),
    remove: vi.fn(),
  };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [PostsController],
      providers: [
        { provide: PostsService, useValue: mockService },
        { provide: PostWhyService, useValue: mockWhy },
        { provide: PostCollaboratorsService, useValue: mockCollaborators },
      ],
      guards: [
        { guard: JwtAuthGuard, mode: 'session' },
        { guard: EmailVerifiedGuard, mode: 'allow' },
        { guard: JwtOptionalGuard, mode: 'optional' },
        { guard: OwnershipGuard, mode: 'allow' },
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

  it('rejects create without a session', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/posts')
      .send({ caption: 'Hello' })
      .expect(401);

    expect(mockService.create).not.toHaveBeenCalled();
  });

  it('rejects create with a non-whitelisted body field', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set(BEARER)
      .send({ caption: 'Hello', authorId: 'attacker' })
      .expect(400);

    expect(mockService.create).not.toHaveBeenCalled();
  });

  it('creates a post as the session profile', async () => {
    mockService.create.mockResolvedValue({ id: 'post-1' });

    const res = await request(app.getHttpServer())
      .post('/api/v1/posts')
      .set(BEARER)
      .send({ caption: 'Hello' })
      .expect(201);

    expect(res.body).toEqual({ id: 'post-1' });
    expect(mockService.create).toHaveBeenCalledWith(TEST_USER.profileId, {
      caption: 'Hello',
    });
  });

  it('lists posts with the viewer profile when authenticated', async () => {
    mockService.findAll.mockResolvedValue({ data: [] });

    await request(app.getHttpServer())
      .get('/api/v1/posts')
      .query({ page: 1, limit: 10, sort: 'trending' })
      .set(BEARER)
      .expect(200);

    expect(mockService.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, limit: 10 }),
      'trending',
      TEST_USER.profileId,
    );
  });

  it('says why a post is shown, to the session Profile or to a visitor', async () => {
    mockWhy.why.mockResolvedValue({ reasons: [{ code: 'new' }] });

    const res = await request(app.getHttpServer())
      .get('/api/v1/posts/post-1/why')
      .set(BEARER)
      .expect(200);
    expect(res.body).toEqual({ reasons: [{ code: 'new' }] });
    expect(mockWhy.why).toHaveBeenCalledWith('post-1', TEST_USER.profileId);

    await request(app.getHttpServer())
      .get('/api/v1/posts/post-1/why')
      .expect(200);
    expect(mockWhy.why).toHaveBeenLastCalledWith('post-1', undefined);
  });

  it('never gives a team member the "promoted" reason (PD-094)', async () => {
    mockWhy.why.mockResolvedValue({
      reasons: [
        { code: 'promoted', username: 'ana', countries: [] },
        { code: 'new' },
      ],
    });
    const controller = app.get(PostsController);

    const member = { ...TEST_USER, memberRole: 'EDITOR' as const };
    expect(await controller.why(member, 'post-1')).toEqual({
      reasons: [{ code: 'new' }],
    });
    // The owner of the Business Profile still reads it.
    expect((await controller.why(TEST_USER, 'post-1')).reasons).toContainEqual({
      code: 'promoted',
      username: 'ana',
      countries: [],
    });
  });

  it('lists posts without a profile when anonymous', async () => {
    mockService.findAll.mockResolvedValue({ data: [] });

    await request(app.getHttpServer())
      .get('/api/v1/posts')
      .query({ page: 1, limit: 10, sort: 'latest' })
      .expect(200);

    expect(mockService.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, limit: 10 }),
      'latest',
      undefined,
    );
  });

  it('loads Frames with the viewer profile when present', async () => {
    mockService.getFramesFeed.mockResolvedValue({ data: [] });

    await request(app.getHttpServer())
      .get('/api/v1/posts/frames')
      .query({ page: 1, limit: 10 })
      .set(BEARER)
      .expect(200);

    expect(mockService.getFramesFeed).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, limit: 10 }),
      TEST_USER.profileId,
    );
  });

  it('loads Frames without a profile when anonymous', async () => {
    mockService.getFramesFeed.mockResolvedValue({ data: [] });

    await request(app.getHttpServer())
      .get('/api/v1/posts/frames')
      .query({ page: 1, limit: 10 })
      .expect(200);

    expect(mockService.getFramesFeed).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, limit: 10 }),
      undefined,
    );
  });

  it('lists another profile posts with type and viewer profileId', async () => {
    mockService.findByUser.mockResolvedValue({ data: [] });

    await request(app.getHttpServer())
      .get('/api/v1/posts/user/alice')
      .query({ page: 1, limit: 10, type: 'FRAME' })
      .set(BEARER)
      .expect(200);

    expect(mockService.findByUser).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({ page: 1, limit: 10 }),
      'FRAME',
      TEST_USER.profileId,
    );
  });

  it('lists another profile posts without a viewer when anonymous', async () => {
    mockService.findByUser.mockResolvedValue({ data: [] });

    await request(app.getHttpServer())
      .get('/api/v1/posts/user/alice')
      .query({ page: 1, limit: 10, type: 'POST' })
      .expect(200);

    expect(mockService.findByUser).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({ page: 1, limit: 10 }),
      'POST',
      undefined,
    );
  });

  it('loads tagged posts and hashtag posts without a session', async () => {
    mockService.getTaggedPosts.mockResolvedValue({ data: [] });
    mockService.getByTag.mockResolvedValue({ data: [] });

    await request(app.getHttpServer())
      .get('/api/v1/posts/user/alice/tagged')
      .query({ page: 1, limit: 10 })
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/posts/tags/sfera')
      .query({ page: 1, limit: 10 })
      .expect(200);

    // Anonymous viewers are forwarded as undefined.
    expect(mockService.getTaggedPosts).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({ page: 1, limit: 10 }),
      undefined,
    );
    expect(mockService.getByTag).toHaveBeenCalledWith(
      'sfera',
      expect.objectContaining({ page: 1, limit: 10 }),
      undefined,
    );
  });

  it('loads one post with the viewer profile when present', async () => {
    mockService.findOne.mockResolvedValue({ id: 'post-1' });

    await request(app.getHttpServer())
      .get('/api/v1/posts/post-1')
      .set(BEARER)
      .expect(200);

    expect(mockService.findOne).toHaveBeenCalledWith(
      'post-1',
      TEST_USER.profileId,
    );
  });

  it('loads one post without a profile when anonymous', async () => {
    mockService.findOne.mockResolvedValue({ id: 'post-1' });

    await request(app.getHttpServer()).get('/api/v1/posts/post-1').expect(200);

    expect(mockService.findOne).toHaveBeenCalledWith('post-1', undefined);
  });

  it('updates and deletes by post id with a session', async () => {
    mockService.update.mockResolvedValue({ id: 'post-1' });
    mockService.remove.mockResolvedValue(undefined);

    await request(app.getHttpServer())
      .put('/api/v1/posts/post-1')
      .set(BEARER)
      .send({ caption: 'Edited' })
      .expect(200);
    await request(app.getHttpServer())
      .delete('/api/v1/posts/post-1')
      .set(BEARER)
      .expect(204);

    expect(mockService.update).toHaveBeenCalledWith('post-1', {
      caption: 'Edited',
    });
    expect(mockService.remove).toHaveBeenCalledWith('post-1');
  });

  it('pins a post to the profile and unpins it, by post id', async () => {
    mockService.pinToProfile.mockResolvedValue({ id: 'post-1' });
    mockService.unpinFromProfile.mockResolvedValue({ id: 'post-1' });

    await request(app.getHttpServer())
      .post('/api/v1/posts/post-1/profile-pin')
      .set(BEARER)
      .expect(201);
    await request(app.getHttpServer())
      .delete('/api/v1/posts/post-1/profile-pin')
      .set(BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/posts/post-1/profile-pin')
      .expect(401);

    expect(mockService.pinToProfile).toHaveBeenCalledTimes(1);
    expect(mockService.pinToProfile).toHaveBeenCalledWith('post-1');
    expect(mockService.unpinFromProfile).toHaveBeenCalledWith('post-1');
  });

  it('lets the author see, invite and remove the collaborator of a post', async () => {
    mockCollaborators.get.mockResolvedValue(null);
    mockCollaborators.invite.mockResolvedValue({ status: 'PENDING' });
    mockCollaborators.remove.mockResolvedValue({ postId: 'post-1' });

    await request(app.getHttpServer())
      .get('/api/v1/posts/post-1/collaborator')
      .set(BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/posts/post-1/collaborator')
      .send({ username: 'ana' })
      .set(BEARER)
      .expect(201);
    await request(app.getHttpServer())
      .delete('/api/v1/posts/post-1/collaborator')
      .set(BEARER)
      .expect(200);

    expect(mockCollaborators.get).toHaveBeenCalledWith('post-1');
    expect(mockCollaborators.invite).toHaveBeenCalledWith('post-1', 'ana');
    expect(mockCollaborators.remove).toHaveBeenCalledWith('post-1');
  });

  it('refuses an invitation without a session or without a username', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/posts/post-1/collaborator')
      .send({ username: 'ana' })
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/posts/post-1/collaborator')
      .send({})
      .set(BEARER)
      .expect(400);
    expect(mockCollaborators.invite).not.toHaveBeenCalled();
  });

  it('rejects admin delete with a user session', async () => {
    await request(app.getHttpServer())
      .delete('/api/v1/posts/post-1/admin')
      .set(BEARER)
      .expect(401);

    expect(mockService.adminRemove).not.toHaveBeenCalled();
  });

  it('admin-deletes by post id with an admin session', async () => {
    mockService.adminRemove.mockResolvedValue(undefined);

    await request(app.getHttpServer())
      .delete('/api/v1/posts/post-1/admin')
      .set(ADMIN_BEARER)
      .expect(204);

    expect(mockService.adminRemove).toHaveBeenCalledWith('post-1');
  });
});
