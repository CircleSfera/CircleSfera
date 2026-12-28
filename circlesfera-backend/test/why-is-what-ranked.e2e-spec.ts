import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { FeedService } from '../src/feed/feed.service.js';
import { PostWhyService } from '../src/posts/post-why.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  createFollow,
  createPost,
  createUserWithProfile,
} from './factories/index.js';

// The reason For You labels a post with, and the first one "Why am I seeing
// this?" gives of it, are the same for every post it ranks.
describe('Why a post is shown is what ranked it (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const userIds: string[] = [];
  const names = new Map<string, string>();
  let viewer: string;

  const person = async () => {
    const { user, profile } = await createUserWithProfile(prisma);
    userIds.push(user.id);
    return profile.id;
  };
  // Vectors in a plane of two directions, to know how alike two posts are.
  const direction = (x: number, y: number) =>
    JSON.stringify([x, y, ...Array(1534).fill(0)]);
  const post = async (
    name: string,
    profileId: string,
    vector: string,
    performanceScore = 0,
  ) => {
    const { id } = await createPost(prisma, profileId, {});
    names.set(id, name);
    await prisma.post.update({ where: { id }, data: { performanceScore } });
    await prisma.$executeRaw`
      INSERT INTO "post_embeddings" ("postId", "vector")
      VALUES (${id}, ${vector}::vector)`;
    return id;
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);

    viewer = await person();
    const [friend, followed, stranger] = [
      await person(),
      await person(),
      await person(),
    ];
    await createFollow(prisma, viewer, friend);
    await createFollow(prisma, viewer, followed);
    await prisma.closeFriend.create({
      data: { profileId: viewer, friendId: friend },
    });
    const opposite = direction(-1, -1);
    await post('of a close friend', friend, opposite);
    await post('of someone followed', followed, opposite);
    await post('like the average of what they like', stranger, direction(1, 1));
    // Close to one of the posts they liked, far from what they like.
    await post('like one of them only', stranger, direction(1, -0.5));
    await post('popular', stranger, opposite, 50);
    await post('of nobody they know', stranger, opposite);
    for (const [x, y] of [
      [1, 0],
      [0, 1],
    ]) {
      const liked = await post('liked', stranger, direction(x, y));
      await prisma.like.create({ data: { profileId: viewer, postId: liked } });
    }
  }, 120_000);

  afterAll(async () => {
    await prisma?.user.deleteMany({ where: { id: { in: userIds } } });
    await app?.close();
  });

  it('gives of each post of For You the reason it is labelled with', async () => {
    const { data } = await app
      .get(FeedService)
      .getHybridFeed(viewer, { page: 1, limit: 50 });
    const ranked = (
      data as Array<{ id: string; recommendationReason: string }>
    ).filter(({ id }) => names.has(id));
    const labels = Object.fromEntries(
      ranked.map((p) => [names.get(p.id), p.recommendationReason]),
    );
    expect(labels).toEqual({
      'of a close friend': 'close_friend',
      'of someone followed': 'following',
      'like the average of what they like': 'interest',
      'like one of them only': 'new',
      liked: 'interest',
      popular: 'popular',
      'of nobody they know': 'new',
    });

    const asLabelled: Record<string, string> = { similar_content: 'interest' };
    for (const { id, recommendationReason } of ranked) {
      const { reasons } = await app.get(PostWhyService).why(id, viewer);
      const [{ code }] = reasons;
      expect(asLabelled[code] ?? code, names.get(id)).toBe(
        recommendationReason,
      );
    }
  });
});
