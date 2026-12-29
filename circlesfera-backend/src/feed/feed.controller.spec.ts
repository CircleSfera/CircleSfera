import { randomUUID } from 'node:crypto';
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
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import {
  BEARER,
  createControllerApp,
  TEST_USER,
} from '../common/testing/http-controller.js';
import {
  STORIES_WATCHED_MAX,
  STORIES_WATCHED_TEXT_MAX,
} from './dto/between-stories.dto.js';
import { FeedController } from './feed.controller.js';
import { FeedService } from './feed.service.js';

describe('FeedController', () => {
  let app: INestApplication;

  const mockService = {
    getHybridFeed: vi.fn(),
    getFollowingFeed: vi.fn(),
    getFavoritesFeed: vi.fn(),
    betweenStories: vi.fn(),
  };

  beforeAll(async () => {
    app = await createControllerApp({
      controllers: [FeedController],
      providers: [{ provide: FeedService, useValue: mockService }],
      guards: [{ guard: JwtAuthGuard, mode: 'session' }],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects Following without a session', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/feed/following')
      .query({ page: 1, limit: 10 })
      .expect(401);

    expect(mockService.getFollowingFeed).not.toHaveBeenCalled();
  });

  it('gives as many ads between stories as there is room for, to a session', async () => {
    const ask = (places: string) =>
      request(app.getHttpServer())
        .get('/api/v1/feed/between-stories')
        .query({ places });
    await ask('2').expect(401);
    for (const places of ['0', '11', 'many']) {
      await ask(places).set(BEARER).expect(400);
    }
    expect(mockService.betweenStories).not.toHaveBeenCalled();

    mockService.betweenStories.mockResolvedValue([{ id: 'ad-post' }]);
    const { body } = await ask('2').set(BEARER).expect(200);
    expect(body).toEqual({ data: [{ id: 'ad-post' }] });
    // An app that does not say which stories are being watched is answered.
    expect(mockService.betweenStories).toHaveBeenCalledWith(
      TEST_USER.profileId,
      2,
      undefined,
    );
  });

  it('takes the stories being watched, separated by commas, no more than fit in an address', async () => {
    const ids = Array.from({ length: STORIES_WATCHED_MAX + 1 }, () =>
      randomUUID(),
    );
    const ask = (watching: string | string[]) =>
      request(app.getHttpServer())
        .get('/api/v1/feed/between-stories')
        .query({ places: '2', watching })
        .set(BEARER);
    for (const wrong of [
      ids.join(','),
      `,,${ids.join(',')}`,
      'not-an-id',
      `${ids[0]},x`,
    ]) {
      await ask(wrong).expect(400);
    }
    // A text far longer than any list of them is not read, even with none.
    // It is written as it is: encoded, no server would take it.
    const commas = ','.repeat(STORIES_WATCHED_TEXT_MAX + 1);
    await request(app.getHttpServer())
      .get(`/api/v1/feed/between-stories?places=2&watching=${commas}`)
      .set(BEARER)
      .expect(400);
    expect(mockService.betweenStories).not.toHaveBeenCalled();

    mockService.betweenStories.mockResolvedValue([]);
    for (const [watching, asked] of [
      [ids.slice(1).join(','), ids.slice(1)],
      // Empty entries take the place of none.
      [`,,${ids.slice(1).join(',')}`, ids.slice(1)],
      [ids[0], [ids[0]]],
      ['', []],
    ] as const) {
      await ask(watching).expect(200);
      expect(mockService.betweenStories).toHaveBeenLastCalledWith(
        TEST_USER.profileId,
        2,
        asked,
      );
    }
  });

  it('gives a team member none, and looks for none', async () => {
    const member = { ...TEST_USER, memberRole: 'EDITOR' as const };
    expect(
      await app.get(FeedController).getBetweenStories(member, { places: 2 }),
    ).toEqual({ data: [] });
    expect(mockService.betweenStories).not.toHaveBeenCalled();

    const page = { page: 1, limit: 10 };
    mockService.getHybridFeed.mockResolvedValue({ data: [] });
    await app.get(FeedController).getForYou(member, page);
    expect(mockService.getHybridFeed.mock.calls[0].at(-1)).toBe(false);
    await app.get(FeedController).getFollowing(member, page);
    expect(mockService.getFollowingFeed.mock.calls[0].at(-1)).toBe(false);
  });

  it('tells the owner a post is of a close friend, and a team member nothing of it', async () => {
    const followed = { id: 'p-2', recommendationReason: 'following' };
    const answer = {
      data: [
        {
          id: 'p-1',
          recommendationReason: 'close_friend',
          recommendationSignals: ['close_friend', 'ranked_for_you'],
        },
        followed,
      ],
      asOf: 'now',
    };
    mockService.getHybridFeed.mockResolvedValue(answer);
    const page = { page: 1, limit: 10 };
    const controller = app.get(FeedController);

    expect(await controller.getForYou(TEST_USER, page)).toEqual(answer);
    const member = { ...TEST_USER, memberRole: 'EDITOR' as const };
    expect(await controller.getForYou(member, page)).toEqual({
      data: [
        {
          id: 'p-1',
          recommendationReason: undefined,
          recommendationSignals: ['ranked_for_you'],
        },
        followed,
      ],
      asOf: 'now',
    });
  });

  it('rejects the Favorites feed without a session', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/feed/favorites')
      .expect(401);
    expect(mockService.getFavoritesFeed).not.toHaveBeenCalled();
  });

  it('loads the Favorites feed of the viewer profile', async () => {
    mockService.getFavoritesFeed.mockResolvedValue({ data: [] });

    await request(app.getHttpServer())
      .get('/api/v1/feed/favorites')
      .query({ page: 2, limit: 10 })
      .set(BEARER)
      .expect(200);

    expect(mockService.getFavoritesFeed).toHaveBeenCalledWith(
      TEST_USER.profileId,
      expect.objectContaining({ page: 2, limit: 10 }),
    );
  });

  it('loads For You with the viewer profile and userId', async () => {
    mockService.getHybridFeed.mockResolvedValue({ data: [] });

    await request(app.getHttpServer())
      .get('/api/v1/feed/foryou')
      .query({ page: 1, limit: 10 })
      .set(BEARER)
      .expect(200);

    expect(mockService.getHybridFeed).toHaveBeenCalledWith(
      TEST_USER.profileId,
      expect.objectContaining({ page: 1, limit: 10 }),
      TEST_USER.userId,
      true,
    );
  });

  it('refuses For You without a session', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/feed/foryou')
      .query({ page: 1, limit: 10 })
      .expect(401);

    expect(mockService.getHybridFeed).not.toHaveBeenCalled();
  });

  it('loads Following as the session profile', async () => {
    mockService.getFollowingFeed.mockResolvedValue({ data: [] });

    await request(app.getHttpServer())
      .get('/api/v1/feed/following')
      .query({ page: 1, limit: 10 })
      .set(BEARER)
      .expect(200);

    expect(mockService.getFollowingFeed).toHaveBeenCalledWith(
      TEST_USER.profileId,
      expect.objectContaining({ page: 1, limit: 10 }),
      true,
    );
  });
});
