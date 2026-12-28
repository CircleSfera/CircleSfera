import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { publicPostListWhere } from '../src/common/policies/public-post-list.policy.js';
import { FeedService } from '../src/feed/feed.service.js';
import { PostsService } from '../src/posts/posts.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { SearchService } from '../src/search/search.service.js';
import {
  createFollow,
  createPost,
  createUserWithProfile,
} from './factories/index.js';
import { uniqueSuffix } from './utils/unique-id.js';

// Who a post is shown to is one rule wherever posts are listed: a private
// Profile's and a followers-only post go to accepted followers alone, and one
// scheduled for later to nobody but its author.
describe('Who sees a post (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let feed: FeedService;
  const word = `whosees${uniqueSuffix().replace(/[^a-z0-9]/gi, '')}`;
  const userIds: string[] = [];
  const names = new Map<string, string>();
  let viewer: string;
  let follower: string;
  let openAuthor: { id: string; username: string };

  const person = async () => {
    const { user, profile } = await createUserWithProfile(prisma);
    userIds.push(user.id);
    return profile;
  };
  // Ahead of any post another test left.
  const post = async (
    name: string,
    profileId: string,
    over: Parameters<typeof createPost>[2] & { scheduled?: boolean } = {},
  ) => {
    const { scheduled, ...overrides } = over;
    const { id } = await createPost(prisma, profileId, {
      caption: `${word} ${name}`,
      hashtags: [word],
      ...overrides,
    });
    names.set(id, name);
    await prisma.post.update({
      where: { id },
      data: {
        performanceScore: 1_000_000,
        ...(scheduled && {
          scheduledStatus: 'SCHEDULED',
          scheduledAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        }),
      },
    });
    await prisma.$executeRaw`
      INSERT INTO "post_embeddings" ("postId", "vector")
      VALUES (${id}, ${JSON.stringify(Array(1536).fill(0.5))}::vector)`;
    return id;
  };
  const ours = (posts: Array<{ id: string }>) =>
    posts
      .map(({ id }) => names.get(id))
      .filter(Boolean)
      .sort();

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    feed = app.get(FeedService);

    viewer = (await person()).id;
    follower = (await person()).id;
    openAuthor = await person();
    const closed = await person();
    await prisma.profile.update({
      where: { id: closed.id },
      data: { privacyLevel: 'PRIVATE' },
    });
    for (const author of [openAuthor, closed]) {
      await createFollow(prisma, follower, author.id);
      // The viewer has them as close friends, and follows neither.
      await prisma.closeFriend.create({
        data: { profileId: viewer, friendId: author.id },
      });
    }
    await createFollow(prisma, viewer, closed.id, 'PENDING');
    await post('open', openAuthor.id);
    await post('open for followers', openAuthor.id, {
      visibility: 'FOLLOWERS',
    });
    await post('open for nobody', openAuthor.id, { visibility: 'PRIVATE' });
    await post('open scheduled', openAuthor.id, { scheduled: true });
    await post('open Frame', openAuthor.id, { type: 'FRAME' });
    await post('open scheduled Frame', openAuthor.id, {
      type: 'FRAME',
      scheduled: true,
    });
    await post('closed', closed.id);
    await post('closed scheduled', closed.id, { scheduled: true });
  }, 120_000);

  afterAll(async () => {
    try {
      await prisma?.user.deleteMany({ where: { id: { in: userIds } } });
      await prisma?.hashtag.deleteMany({ where: { tag: word } });
    } finally {
      await app?.close();
    }
  });

  const forYou = async (profileId: string) =>
    ours((await feed.getHybridFeed(profileId, { page: 1, limit: 50 })).data);

  it('ranks for each only the posts they may open, liked something or not', async () => {
    const forStranger = ['open', 'open Frame'];
    const forFollower = ['closed', 'open', 'open Frame', 'open for followers'];
    expect(await forYou(viewer)).toEqual(forStranger);
    expect(await forYou(follower)).toEqual(forFollower);

    // With a post liked, by what it is like: the other ranking.
    const other = await person();
    const liked = await post('liked', other.id);
    await prisma.like.createMany({
      data: [viewer, follower].map((profileId) => ({
        profileId,
        postId: liked,
      })),
    });
    // Another page size is another entry of the cache.
    const ranked = async (profileId: string) =>
      ours((await feed.getHybridFeed(profileId, { page: 1, limit: 49 })).data);
    expect(await ranked(viewer)).toEqual(forStranger);
    expect(await ranked(follower)).toEqual(forFollower);
  });

  it('lists a post scheduled for later nowhere but to its author', async () => {
    const posts = app.get(PostsService);
    const page = { page: 1, limit: 50 };
    const lists = async (who: string) => ({
      tag: ours((await posts.getByTag(word, page, who)).data),
      profile: ours(
        (await posts.findByUser(openAuthor.username, page, undefined, who))
          .data,
      ),
      search: ours(await app.get(SearchService).searchPosts(word, who)),
      trending: ours(await app.get(SearchService).getTrending(50, who)),
      publicList: ours(
        await prisma.post.findMany({
          where: {
            AND: [
              { caption: { startsWith: word } },
              await publicPostListWhere(prisma, who),
            ],
          },
        }),
      ),
    });
    for (const [list, shown] of Object.entries(await lists(viewer))) {
      expect(shown, list).toEqual(
        expect.arrayContaining(['open', 'open Frame']),
      );
      expect(
        shown.filter((name) => name?.includes('scheduled')),
        list,
      ).toEqual([]);
    }
    expect((await lists(openAuthor.id)).profile).toContain('open scheduled');
  });
});
