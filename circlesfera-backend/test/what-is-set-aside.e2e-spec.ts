import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { FeedService } from '../src/feed/feed.service.js';
import { FeedPreferencesService } from '../src/feed/feed-preferences.service.js';
import { PostsService } from '../src/posts/posts.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { UsersService } from '../src/users/users.service.js';
import { createPost, createUserWithProfile } from './factories/index.js';
import { uniqueSuffix } from './utils/unique-id.js';

// What a person sets aside (a post, the posts of someone, a word, someone
// they muted) comes back in no list that suggests posts to them. What they
// look for themselves still shows it.
describe('What a person set aside (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let posts: PostsService;
  const tag = `setaside${uniqueSuffix().replace(/[^a-z0-9]/gi, '')}`;
  const userIds: string[] = [];
  const names = new Map<string, string>();
  let viewer: { id: string; userId: string };
  let hiddenAuthor: string;
  let mutedAuthor: string;
  let mutedBefore: string;

  const person = async () => {
    const { user, profile } = await createUserWithProfile(prisma);
    userIds.push(user.id);
    return { id: profile.id, userId: user.id, username: profile.username };
  };
  // Ahead of any post another test left.
  const post = async (
    name: string,
    profileId: string,
    type: 'POST' | 'FRAME',
    caption: string | null = `A day at sea #${tag}`,
  ) => {
    const { id } = await createPost(prisma, profileId, {
      caption: caption as string,
      hashtags: [tag],
      type,
    });
    names.set(id, name);
    await prisma.post.update({
      where: { id },
      data: { caption, performanceScore: 1_000_000 },
    });
    return id;
  };
  const ours = (list: Array<{ id: string }>) =>
    list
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
    posts = app.get(PostsService);
    const preferences = app.get(FeedPreferencesService);

    viewer = await person();
    const author = (await person()).id;
    hiddenAuthor = (await person()).id;
    mutedAuthor = (await person()).id;
    mutedBefore = (await person()).id;
    for (const type of ['POST', 'FRAME'] as const) {
      const hidden = await post('hidden', author, type);
      await preferences.hidePost(viewer.id, hidden);
      await post('open', author, type);
      await post('without caption', author, type, null);
      await post('with the word', author, type, 'Big SPOILER 100% ahead');
      await post('like the word', author, type, 'Big spoiler 100 ahead');
      await post('of who is hidden', hiddenAuthor, type);
      await post('of who is muted', mutedAuthor, type);
      await post('of who was muted', mutedBefore, type);
      await post('own', viewer.id, type, 'My spoiler 100% too');
    }
    await preferences.hideAuthor(viewer.id, hiddenAuthor);
    await preferences.muteKeyword(viewer.id, 'spoiler 100%');
    await prisma.mute.createMany({
      data: [
        { muterId: viewer.id, mutedId: mutedAuthor },
        {
          muterId: viewer.id,
          mutedId: mutedBefore,
          expiresAt: new Date(Date.now() - 60_000),
        },
      ],
    });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
  });

  const shown = [
    'like the word',
    'of who was muted',
    'open',
    'own',
    'without caption',
  ];

  it('stays out of Explore and Frames, which keep the rest', async () => {
    const page = { page: 1, limit: 50 };
    const latest = await posts.findAll(page, 'latest', viewer.id);
    expect(ours(latest.data)).toEqual(shown);
    const frames = await posts.getFramesFeed(page, viewer.id, false);
    expect(ours(frames.data)).toEqual(shown);
  });

  it('stays out of the popular posts, also when the page was kept before', async () => {
    const feed = app.get(FeedService) as unknown as {
      getTrendingFeed(
        page: number,
        limit: number,
        skip: number,
        profileId: string,
        asOf: Date | undefined,
        hasPaid: boolean,
      ): Promise<{ data: Array<{ id: string }> }>;
    };
    const popular = async (profileId: string) =>
      (await feed.getTrendingFeed(1, 50, 0, profileId, undefined, false)).data;
    expect(ours(await popular(viewer.id))).toEqual([...shown, ...shown].sort());

    const reader = (await person()).id;
    const preferences = app.get(FeedPreferencesService);
    const ids = async () => (await popular(reader)).map(({ id }) => id);
    const [first] = await ids();
    await preferences.hidePost(reader, first);
    expect(await ids()).not.toContain(first);
    // And back at once when they change their mind.
    await preferences.unhidePost(reader, first);
    expect(await ids()).toContain(first);
  });

  it('still shows in what the person looks for', async () => {
    const byTag = await posts.getByTag(tag, { page: 1, limit: 50 }, viewer.id);
    expect(ours(byTag.data)).toEqual(
      expect.arrayContaining(['hidden', 'of who is hidden', 'of who is muted']),
    );
  });

  it('suggests following nobody the person hid or muted', async () => {
    const suggested = (
      await app.get(UsersService).getSuggestions(viewer.userId, 5000)
    ).map(({ id }) => id);
    expect(suggested).toContain(mutedBefore);
    expect(suggested).not.toContain(hiddenAuthor);
    expect(suggested).not.toContain(mutedAuthor);
  });
});
