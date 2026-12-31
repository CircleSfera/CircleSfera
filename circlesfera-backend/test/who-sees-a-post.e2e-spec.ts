import type { INestApplication } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { AppModule } from '../src/app.module.js';
import { publicPostListWhere } from '../src/common/policies/public-post-list.policy.js';
import { FeedService } from '../src/feed/feed.service.js';
import { FeedInboxService } from '../src/feed/feed-inbox.service.js';
import { PostCollaboratorsService } from '../src/posts/post-collaborators.service.js';
import { PostsService } from '../src/posts/posts.service.js';
import { PostDistributionService } from '../src/posts/services/post-distribution.service.js';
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
  let closedAuthor: { id: string; username: string };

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
    closedAuthor = closed;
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
    // Liked just now, so they come first among the trending ones.
    const fan = await person();
    await prisma.like.createMany({
      data: [...names.keys()].map((postId) => ({ profileId: fan.id, postId })),
    });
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

  it('ranks posts of years ago, and those with the most interactions', async () => {
    // The posts of this file have a score past any real one.
    const longAgo = await post('open from long ago', openAuthor.id);
    await prisma.post.update({
      where: { id: longAgo },
      data: { createdAt: new Date(Date.now() - 900 * 24 * 60 * 60 * 1000) },
    });
    try {
      const { data } = await feed.getHybridFeed(viewer, { page: 1, limit: 50 });
      const ranked = data as Array<{
        id: string;
        recommendationSignals: string[];
      }>;
      expect(ranked).not.toHaveLength(0);
      // By the ranking, not by the list that stands in when it fails.
      for (const { recommendationSignals } of ranked) {
        expect(recommendationSignals).toContain('ranked_for_you');
      }
    } finally {
      await prisma.post.delete({ where: { id: longAgo } });
      names.delete(longAgo);
    }
  });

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
    // Another size on each run is another entry of the cache.
    const trendingSize = 60 + Math.floor(Math.random() * 400);
    const page = { page: 1, limit: 50 };
    const lists = async (who: string) => ({
      tag: ours((await posts.getByTag(word, page, who)).data),
      profile: ours(
        (await posts.findByUser(openAuthor.username, page, undefined, who))
          .data,
      ),
      search: ours(await app.get(SearchService).searchPosts(word, who)),
      trending: ours(
        await app.get(SearchService).getTrending(trendingSize, who),
      ),
      publicList: ours(
        await prisma.post.findMany({
          where: {
            AND: [
              { caption: { startsWith: word } },
              await publicPostListWhere(prisma, who, {
                allowMature: false,
                blurSensitiveContent: true,
              }),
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

  it('shows in Following a post of a private Profile only while its reader follows it', async () => {
    const reader = (await person()).id;
    const inbox = app.get(FeedInboxService);
    const [closedPost] = [...names].find(([, name]) => name === 'closed') ?? [
      '',
    ];
    // The closed one is the newest of the inbox, and the page holds one.
    const following = async () => {
      await inbox.fanoutToFollowers([reader], closedPost);
      return ours(
        (await feed.getFollowingFeed(reader, { page: 1, limit: 1 })).data,
      );
    };
    await createFollow(prisma, reader, openAuthor.id);
    await createFollow(prisma, reader, closedAuthor.id);
    expect(await following()).toEqual(['closed']);
    await prisma.follow.deleteMany({
      where: { followerId: reader, followingId: closedAuthor.id },
    });
    // Another takes its place: the page is not left empty.
    expect(await following()).toEqual(['open Frame']);
  });

  it('shows in Following those a new person starts to follow after publishing', async () => {
    const newcomer = (await person()).id;
    await post('own', newcomer);
    const following = async () =>
      ours(
        (await feed.getFollowingFeed(newcomer, { page: 1, limit: 50 })).data,
      );
    expect(await following()).toEqual(['own']);
    await createFollow(prisma, newcomer, openAuthor.id);
    // Read twice: the second time what was made the first is there.
    for (const _again of [1, 2]) {
      const read = await following();
      expect(read).toEqual(
        expect.arrayContaining(['open', 'open for followers', 'own']),
      );
      expect(read).not.toContain('closed');
    }
    // The earlier posts of someone followed later come too.
    await createFollow(prisma, newcomer, closedAuthor.id);
    expect(await following()).toEqual(
      expect.arrayContaining(['closed', 'open', 'own']),
    );
    await prisma.follow.deleteMany({
      where: { followerId: newcomer, followingId: closedAuthor.id },
    });
    expect(await following()).not.toContain('closed');
    // Followed again, and once more without a look in between.
    await createFollow(prisma, newcomer, closedAuthor.id);
    expect(await following()).toContain('closed');
    await prisma.follow.deleteMany({
      where: { followerId: newcomer, followingId: closedAuthor.id },
    });
    await post('closed meanwhile', closedAuthor.id);
    await createFollow(prisma, newcomer, closedAuthor.id);
    expect(await following()).toContain('closed meanwhile');
  });

  it("follows the author's audience on the Profile of whoever co-authors the post", async () => {
    const coAuthored = await post('closed, co-authored', closedAuthor.id);
    await prisma.postCollaborator.create({
      data: {
        postId: coAuthored,
        profileId: openAuthor.id,
        status: 'ACCEPTED',
      },
    });
    const onProfile = async (who: string) =>
      ours(
        (
          await app
            .get(PostsService)
            .findByUser(
              openAuthor.username,
              { page: 1, limit: 50 },
              undefined,
              who,
            )
        ).data,
      );
    expect(await onProfile(follower)).toContain('closed, co-authored');
    expect(await onProfile(viewer)).not.toContain('closed, co-authored');
    expect(await onProfile(viewer)).toContain('open');
  });

  it('tells who is invited to a scheduled post once it is out, and to a published one at once', async () => {
    const events = vi.spyOn(app.get(EventEmitter2), 'emit');
    onTestFinished(() => events.mockRestore());
    const told = () =>
      events.mock.calls.filter(
        ([name, notice]) =>
          name === 'notification.create' && notice.type === 'COLLAB_INVITE',
      ).length;
    const invited = await prisma.profile.findUniqueOrThrow({
      where: { id: viewer },
      select: { username: true },
    });
    const collaborators = app.get(PostCollaboratorsService);

    const later = await post('invited, later', openAuthor.id, {
      scheduled: true,
    });
    await collaborators.invite(later, invited.username);
    expect(told()).toBe(0);
    // What its publication writes down is whom to tell.
    const undo = new Error('undone');
    await expect(
      prisma.$transaction(async (tx) => {
        await app
          .get(PostDistributionService)
          .recordPublished(tx, later, { wasScheduled: true });
        const [recorded] = await tx.outboxEvent.findMany({
          where: { payload: { path: ['postId'], equals: later } },
        });
        expect(recorded?.payload).toMatchObject({
          invitedAt: expect.any(String),
        });
        throw undo;
      }),
    ).rejects.toBe(undo);

    const now = await post('invited, now', openAuthor.id);
    await collaborators.invite(now, invited.username);
    expect(told()).toBe(1);

    // Invited while it is being published: the invitation waits, and tells.
    const meanwhile = await post('invited, meanwhile', openAuthor.id, {
      scheduled: true,
    });
    let done = false;
    let invitation: Promise<unknown> = Promise.resolve();
    await prisma.$transaction(async (tx) => {
      await tx.post.update({
        where: { id: meanwhile },
        data: { scheduledStatus: 'PUBLISHED' },
      });
      invitation = collaborators
        .invite(meanwhile, invited.username)
        .finally(() => {
          done = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(done).toBe(false);
    });
    await invitation;
    expect(told()).toBe(2);
  });
});
