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
import { EmailVerifiedGuard } from '../auth/guards/email-verified.guard.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { OwnershipGuard } from '../auth/guards/ownership.guard.js';
import {
  BEARER,
  createControllerApp,
  TEST_USER,
} from '../common/testing/http-controller.js';
import { StoryStickersService } from '../story-stickers/story-stickers.service.js';
import { StoriesController } from './stories.controller.js';
import { StoriesService } from './stories.service.js';

const mockStickers = {
  respond: vi.fn(async () => ({ id: 'sticker-1' })),
  results: vi.fn(async () => ({ id: 'sticker-1' })),
};

describe('StoriesController', () => {
  let app: INestApplication;

  const mockService = {
    create: vi.fn(),
    plus: vi.fn(),
    findAll: vi.fn(),
    findByUser: vi.fn(),
    getArchive: vi.fn(),
    delete: vi.fn(),
    view: vi.fn(),
    getViews: vi.fn(),
    addReaction: vi.fn(),
    getReactions: vi.fn(),
  };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [StoriesController],
      providers: [
        { provide: StoriesService, useValue: mockService },
        { provide: StoryStickersService, useValue: mockStickers },
      ],
      guards: [
        { guard: JwtAuthGuard, mode: 'session' },
        { guard: EmailVerifiedGuard, mode: 'allow' },
        { guard: OwnershipGuard, mode: 'allow' },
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
      .post('/api/v1/stories')
      .send({ url: 'https://cdn.example/story.jpg' })
      .expect(401);

    expect(mockService.create).not.toHaveBeenCalled();
  });

  it('rejects create with a non-whitelisted body field', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/stories')
      .set(BEARER)
      .send({
        url: 'https://cdn.example/story.jpg',
        authorId: 'attacker',
      })
      .expect(400);

    expect(mockService.create).not.toHaveBeenCalled();
  });

  it('tells the session profile whether it has Stories Plus', async () => {
    mockService.plus.mockResolvedValue({ plus: true });

    await request(app.getHttpServer()).get('/api/v1/stories/plus').expect(401);
    const res = await request(app.getHttpServer())
      .get('/api/v1/stories/plus')
      .set(BEARER)
      .expect(200);

    expect(res.body).toEqual({ plus: true });
    expect(mockService.plus).toHaveBeenCalledWith(TEST_USER.profileId);
  });

  it('takes a length of a day or two, and no other', async () => {
    mockService.create.mockResolvedValue({ id: 'story-1' });
    const send = (lastsHours: unknown) =>
      request(app.getHttpServer())
        .post('/api/v1/stories')
        .set(BEARER)
        .send({ url: 'https://cdn.example/story.jpg', lastsHours });

    for (const refused of [0, 25, 72, -48, 'forever']) {
      await send(refused).expect(400);
    }
    expect(mockService.create).not.toHaveBeenCalled();

    await send(48).expect(201);
    expect(mockService.create).toHaveBeenCalledWith(
      TEST_USER.profileId,
      expect.objectContaining({ lastsHours: 48 }),
    );
  });

  it('creates a story as the session profile', async () => {
    mockService.create.mockResolvedValue({ id: 'story-1' });

    const res = await request(app.getHttpServer())
      .post('/api/v1/stories')
      .set(BEARER)
      .send({ url: 'https://cdn.example/story.jpg' })
      .expect(201);

    expect(res.body).toEqual({ id: 'story-1' });
    expect(mockService.create).toHaveBeenCalledWith(
      TEST_USER.profileId,
      expect.objectContaining({
        url: 'https://cdn.example/story.jpg',
      }),
    );
  });

  it('answers a sticker as the session profile', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/stories/stickers/sticker-1/responses')
      .set(BEARER)
      .send({ optionIndex: 1 })
      .expect(201);

    expect(res.body).toEqual({ id: 'sticker-1' });
    expect(mockStickers.respond).toHaveBeenCalledWith(
      TEST_USER.profileId,
      'sticker-1',
      { optionIndex: 1 },
    );
  });

  it('refuses an answer without a session or with an unknown field', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/stories/stickers/sticker-1/responses')
      .send({ optionIndex: 1 })
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/v1/stories/stickers/sticker-1/responses')
      .set(BEARER)
      .send({ optionIndex: 1, votes: 99 })
      .expect(400);
    expect(mockStickers.respond).not.toHaveBeenCalled();
  });

  it('reads what a sticker has gathered for the session profile', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/stories/stickers/sticker-1')
      .set(BEARER)
      .expect(200);

    expect(mockStickers.results).toHaveBeenCalledWith(
      TEST_USER.profileId,
      'sticker-1',
    );
  });

  it('lists the feed with the viewer profile when present', async () => {
    mockService.findAll.mockResolvedValue([]);

    await request(app.getHttpServer())
      .get('/api/v1/stories')
      .set(BEARER)
      .expect(200);

    expect(mockService.findAll).toHaveBeenCalledWith(TEST_USER.profileId);
  });

  // Stories are read with a session only.
  it.each([
    ['/api/v1/stories', mockService.findAll],
    ['/api/v1/stories/user/alice', mockService.findByUser],
  ])('refuses %s without a session', async (path, handler) => {
    await request(app.getHttpServer()).get(path).expect(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it('loads another profile stories with the viewer profileId', async () => {
    mockService.findByUser.mockResolvedValue([]);

    await request(app.getHttpServer())
      .get('/api/v1/stories/user/alice')
      .set(BEARER)
      .expect(200);

    expect(mockService.findByUser).toHaveBeenCalledWith(
      'alice',
      TEST_USER.profileId,
    );
  });

  it('reads the archive, deletes and records a view as the session profile', async () => {
    mockService.getArchive.mockResolvedValue([]);
    mockService.delete.mockResolvedValue(undefined);
    mockService.view.mockResolvedValue({ id: 'view-1' });

    await request(app.getHttpServer())
      .get('/api/v1/stories/archive')
      .set(BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .delete('/api/v1/stories/story-1')
      .set(BEARER)
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/v1/stories/story-1/view')
      .set(BEARER)
      .expect(201);

    expect(mockService.getArchive).toHaveBeenCalledWith(TEST_USER.profileId);
    expect(mockService.delete).toHaveBeenCalledWith('story-1');
    expect(mockService.view).toHaveBeenCalledWith(
      'story-1',
      TEST_USER.profileId,
    );
  });

  it('reacts as the session profile', async () => {
    mockService.addReaction.mockResolvedValue({ id: 'rx-1' });

    await request(app.getHttpServer())
      .post('/api/v1/stories/story-1/react')
      .set(BEARER)
      .send({ reaction: '❤️' })
      .expect(201);

    expect(mockService.addReaction).toHaveBeenCalledWith(
      'story-1',
      TEST_USER.profileId,
      '❤️',
    );
  });

  it('rejects reading story views without a session', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/stories/story-1/views')
      .expect(401);

    expect(mockService.getViews).not.toHaveBeenCalled();
  });

  it('gets views (as the session profile) and reactions for a story', async () => {
    mockService.getViews.mockResolvedValue({ data: [{ id: 'v-1' }] });
    mockService.getReactions.mockResolvedValue({ data: [{ id: 'r-1' }] });

    const viewsRes = await request(app.getHttpServer())
      .get('/api/v1/stories/story-1/views')
      .set(BEARER)
      .expect(200);
    expect(viewsRes.body).toEqual({ data: [{ id: 'v-1' }] });
    expect(mockService.getViews).toHaveBeenCalledWith('story-1', undefined, 10);

    const reactionsRes = await request(app.getHttpServer())
      .get('/api/v1/stories/story-1/reactions')
      .set(BEARER)
      .expect(200);
    expect(reactionsRes.body).toEqual({ data: [{ id: 'r-1' }] });
    expect(mockService.getReactions).toHaveBeenCalledWith(
      'story-1',
      TEST_USER.profileId,
      undefined,
      10,
    );
  });

  it('refuses the reactions of a story to someone who is not signed in', async () => {
    mockService.getReactions.mockClear();

    await request(app.getHttpServer())
      .get('/api/v1/stories/story-1/reactions')
      .expect(401);

    expect(mockService.getReactions).not.toHaveBeenCalled();
  });

  it('forwards cursor and limit query params for story views pagination', async () => {
    mockService.getViews.mockResolvedValue({ data: [] });

    await request(app.getHttpServer())
      .get('/api/v1/stories/story-1/views?cursor=v-9&limit=25')
      .set(BEARER)
      .expect(200);

    expect(mockService.getViews).toHaveBeenCalledWith('story-1', 'v-9', 25);
  });
});
