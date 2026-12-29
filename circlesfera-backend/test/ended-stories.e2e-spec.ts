import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Prisma } from '@prisma/client';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { StoryArchiveErasureService } from '../src/archive/story-archive-erasure.service.js';
import {
  canSeeStory,
  openStories,
  REPORTABLE_AFTER_END_MS,
  STORY_ACCESS_SELECT,
  storyViewers,
} from '../src/common/policies/story-access.policy.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  createBlock,
  createCloseFriend,
  createDirectConversation,
  createFollow,
  createUserWithProfile,
} from './factories/index.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

// Proves against the real database that a story that has ended is its
// author's only, with its file, its cover, its reactions and its stickers,
// unless a highlight of its author holds it: then it is seen by whoever it is
// for. Also that a chat keeps the message that shared it, with nothing of it,
// and that it can still be reported for a while.
describe('Ended stories (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let csrfCookie: string;
  let csrfToken: string;
  const userIds: string[] = [];
  type Account = Awaited<ReturnType<typeof newAccount>>;
  let author: Account;
  let viewer: Account;

  const sessionOf = (res: request.Response) => {
    const cookies = ((res.get('Set-Cookie') as string[]) ?? [])
      .filter((c) => /^(access|refresh)_token=/.test(c))
      .map((c) => c.split(';')[0]);
    expect(cookies).toHaveLength(2);
    return cookies.join('; ');
  };
  const newAccount = async () => {
    const created = await createUserWithProfile(prisma);
    userIds.push(created.user.id);
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({ identifier: created.user.email, password: 'Password123!' })
      .expect(200);
    return { ...created, id: created.profile.id, cookie: sessionOf(res) };
  };
  const send = (
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    cookie: string,
    body?: object,
  ) =>
    request(app.getHttpServer())
      [method](`/api/v1${path}`)
      .set('x-csrf-token', csrfToken)
      .set('Cookie', [csrfCookie, cookie])
      .send(body);

  const errorCodeOf = (res: request.Response): unknown => res.body.errorCode;

  const ago = (ms: number) => new Date(Date.now() - ms);
  const later = () => new Date(Date.now() + 60 * 60 * 1000);
  // A story with a poll, and a file and a cover of its own.
  type StoryData = Partial<Omit<Prisma.StoryUncheckedCreateInput, 'stickers'>>;
  const newStory = (over: StoryData = {}) =>
    prisma.story.create({
      data: {
        profileId: author.id,
        url: `/uploads/${randomUUID()}.jpg`,
        thumbnailUrl: `/uploads/${randomUUID()}.webp`,
        expiresAt: later(),
        stickers: {
          create: {
            kind: 'POLL',
            settings: { question: 'Playa?', options: ['Si', 'No'] },
          },
        },
        ...over,
      },
      include: { stickers: true },
    });
  type StoryRow = Awaited<ReturnType<typeof newStory>>;
  const end = (story: StoryRow, expiresAt = ago(1000)) =>
    prisma.story.update({ where: { id: story.id }, data: { expiresAt } });
  const highlight = (storyId: string, profileId = author.id) =>
    prisma.highlight.create({
      data: { profileId, title: 'Kept', stories: { create: { storyId } } },
    });

  // What each door of a story answers to someone.
  const doors = async (story: StoryRow, cookie: string) => {
    const file = (url: string | null) =>
      send('get', '/media/auth-check', cookie).set(
        'x-original-uri',
        url as string,
      );
    const [{ id: sticker }] = story.stickers;
    const answers = [
      await file(story.url),
      await file(story.thumbnailUrl),
      await send('get', `/stories/${story.id}/reactions`, cookie),
      await send('get', `/stories/stickers/${sticker}`, cookie),
      await send('get', `/interactive/poll/${sticker}`, cookie),
      await send('post', `/stories/${story.id}/view`, cookie),
      await send('post', `/stories/${story.id}/react`, cookie, {
        reaction: '🔥',
      }),
    ];
    return answers.map(({ status }) => status);
  };
  const OPEN = [204, 204, 200, 200, 200, 201, 201];
  const CLOSED = [403, 403, 404, 404, 404, 404, 404];

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);

    const csrfRes = await request(app.getHttpServer()).get(
      '/api/v1/csrf-token',
    );
    csrfToken = csrfRes.body.csrfToken;
    csrfCookie =
      ((csrfRes.get('Set-Cookie') as string[]) ?? [])
        .find((c) => c.startsWith('x-csrf-token='))
        ?.split(';')[0] ?? '';
    author = await newAccount();
    viewer = await newAccount();
  });

  afterAll(async () => {
    await prisma?.user.deleteMany({ where: { id: { in: userIds } } });
    await app?.close();
  });

  it('closes to others the moment it ends, and stays its author’s, in their archive with its file', async () => {
    const story = await newStory();
    expect(await doors(story, viewer.cookie)).toEqual(OPEN);

    await end(story);

    expect(await doors(story, viewer.cookie)).toEqual(CLOSED);
    expect(await doors(story, author.cookie)).toEqual(OPEN);
    const archive = await send('get', '/stories/archive', author.cookie).expect(
      200,
    );
    expect(archive.body.map((s: { id: string }) => s.id)).toContain(story.id);
  });

  it('opens again in a highlight of its author, and closes when it is taken off it or the highlight goes', async () => {
    const story = await newStory({ expiresAt: ago(1000) });
    const other = await newStory({ expiresAt: ago(1000) });
    // Someone else's highlight opens nothing.
    await highlight(story.id, viewer.id);
    expect(await doors(story, viewer.cookie)).toEqual(CLOSED);

    // Its author makes one from their archive.
    const { body: made } = await send('post', '/highlights', author.cookie, {
      title: 'Kept',
      storyIds: [story.id],
    }).expect(201);
    expect(await doors(story, viewer.cookie)).toEqual(OPEN);

    await send('patch', `/highlights/${made.id}`, author.cookie, {
      storyIds: [other.id],
    }).expect(200);
    expect(await doors(story, viewer.cookie)).toEqual(CLOSED);
    expect(await doors(other, viewer.cookie)).toEqual(OPEN);

    await send('delete', `/highlights/${made.id}`, author.cookie).expect(200);
    expect(await doors(other, viewer.cookie)).toEqual(CLOSED);
  });

  it('is the same to a member of the author’s team who browses as it', async () => {
    const story = await newStory({ expiresAt: ago(1000) });
    const member = await newAccount();
    await prisma.profileMember.create({
      data: {
        profileId: author.id,
        userId: member.user.id,
        role: 'EDITOR',
        status: 'ACTIVE',
      },
    });
    const switched = await send(
      'post',
      `/profiles/switch/${author.id}`,
      member.cookie,
    );
    const asAuthor = sessionOf(switched);
    const [{ id: sticker }] = story.stickers;

    const results = (cookie: string) =>
      send('get', `/stories/stickers/${sticker}`, cookie);
    await results(member.cookie).expect(404);
    const { body } = await results(asAuthor).expect(200);
    expect(body.isAuthor).toBe(true);
  });

  it('is reported for a while after it ends, by whoever could see it, and never read through it', async () => {
    const story = await newStory({ expiresAt: ago(60 * 1000) });
    const blocked = await newAccount();
    await createBlock(prisma, author.id, blocked.id);
    const report = (cookie: string) =>
      send('post', '/reports', cookie, {
        targetType: 'STORY',
        targetId: story.id,
        reason: 'SPAM',
      });

    const { body } = await report(viewer.cookie).expect(201);
    expect(JSON.stringify(body)).not.toContain(author.id);
    expect(JSON.stringify(body)).not.toContain('/uploads/');
    await report(blocked.cookie).expect(404);
    expect((await doors(story, viewer.cookie))[0]).toBe(403);

    await end(story, ago(REPORTABLE_AFTER_END_MS + 1000));
    await report(viewer.cookie).expect(404);
  });

  it('leaves the message that shared it, with nothing of it, and is shared no more', async () => {
    const friend = await newAccount();
    const story = await newStory();
    const { id: conversationId } = await createDirectConversation(
      prisma,
      viewer.id,
      friend.id,
    );
    const share = (over: object = {}) =>
      send('post', '/chat/messages', viewer.cookie, {
        conversationId,
        content: 'Look',
        storyId: story.id,
        ...over,
      });
    // What the event over the socket says of the story, and the answer.
    const told = async () => {
      const emit = vi.spyOn(app.get(EventEmitter2), 'emit');
      try {
        const { body } = await share().expect(201);
        const [, event] = emit.mock.calls.find(
          ([name]) => name === 'chat.message.sent',
        ) as unknown as [string, { payload: { story: object } }];
        return [body.story, event.payload.story];
      } finally {
        emit.mockRestore();
      }
    };
    const read = async (cookie: string) =>
      (
        await send(
          'get',
          `/chat/conversations/${conversationId}/messages`,
          cookie,
        ).expect(200)
      ).body[0];
    for (const shared of [
      ...(await told()),
      (await read(friend.cookie)).story,
    ]) {
      expect(shared).toMatchObject({
        id: story.id,
        url: story.url,
        openAfterEnd: false,
      });
      for (const kept of ['moderationStatus', 'moderatedAt', 'lastsHours']) {
        expect(shared).not.toHaveProperty(kept);
      }
    }
    // In a highlight before it ends: its card will stay.
    const { id: early } = await highlight(story.id);
    for (const shared of [
      ...(await told()),
      (await read(friend.cookie)).story,
    ]) {
      expect(shared).toMatchObject({ id: story.id, openAfterEnd: true });
    }
    await prisma.highlight.delete({ where: { id: early } });

    await end(story);

    for (const { cookie } of [viewer, friend]) {
      const message = await read(cookie);
      expect(message).toMatchObject({
        content: 'Look',
        storyId: story.id,
        story: null,
      });
      expect(JSON.stringify(message)).not.toContain('/uploads/');
    }
    // With the code the app words it by, a post they can see sent with it too.
    const { id: postId } = await prisma.post.create({
      data: { profileId: viewer.id },
    });
    for (const refused of [await share(), await share({ postId })]) {
      expect(refused.status).toBe(404);
      expect(errorCodeOf(refused)).toBe('STORY_NOT_FOUND');
    }
    // Nor by its author, to someone who may not see it any more.
    await send('post', '/chat/messages', author.cookie, {
      recipientId: friend.id,
      content: 'Look',
      storyId: story.id,
    }).expect(403);

    await highlight(story.id);
    expect((await read(friend.cookie)).story).toMatchObject({
      id: story.id,
      openAfterEnd: true,
    });
    await share().expect(201);
  });

  it('takes no vote or answer in a highlight, through the old routes or the new one', async () => {
    const story = await newStory({ expiresAt: ago(1000) });
    await highlight(story.id);
    const [{ id: stickerId }] = story.stickers;
    const { id: qnaBoxId } = await prisma.storySticker.create({
      data: {
        storyId: story.id,
        kind: 'QUESTION',
        settings: { prompt: 'Ask' },
      },
    });

    for (const [path, body] of [
      ['/interactive/poll/vote', { pollId: stickerId, optionIndex: 0 }],
      ['/interactive/qna/answer', { qnaBoxId, answerText: 'Hi' }],
      [`/stories/stickers/${stickerId}/responses`, { optionIndex: 0 }],
    ] as const) {
      const refused = await send('post', path, viewer.cookie, body);
      expect([path, refused.status, errorCodeOf(refused)]).toEqual([
        path,
        400,
        'STORY_EXPIRED',
      ]);
    }
    expect(
      await prisma.storyStickerResponse.count({
        where: { sticker: { storyId: story.id } },
      }),
    ).toBe(0);
  });

  it('does not close a file its author still shows elsewhere, unless it is closed for another reason', async () => {
    const story = await newStory({ expiresAt: ago(1000) });
    const file = async (url = story.url, cookie = viewer.cookie) =>
      (
        await send('get', '/media/auth-check', cookie).set(
          'x-original-uri',
          url,
        )
      ).status;
    expect(await file()).toBe(403);

    const post = await prisma.post.create({
      data: {
        profileId: author.id,
        media: { create: { url: story.url, type: 'image' } },
      },
    });
    expect(await file()).toBe(204);
    for (const closed of [
      { isCloseFriendsOnly: true },
      { moderationStatus: 'HIDDEN' },
    ] as const) {
      await prisma.story.update({ where: { id: story.id }, data: closed });
      expect(await file()).toBe(403);
      await prisma.story.update({
        where: { id: story.id },
        data: { isCloseFriendsOnly: false, moderationStatus: 'VISIBLE' },
      });
    }
    // One of someone else that names the file opens nothing.
    await prisma.post.update({
      where: { id: post.id },
      data: { profileId: viewer.id },
    });
    expect(await file()).toBe(403);
    await prisma.post.delete({ where: { id: post.id } });

    // The same file, in another story still running.
    const { id: again } = await newStory({ url: story.url });
    expect(await file()).toBe(204);
    await prisma.story.delete({ where: { id: again } });
    expect(await file()).toBe(403);

    // Its cover stays that of a highlight it is no longer in, and only that.
    const cover = story.thumbnailUrl as string;
    const { id: kept } = await highlight(
      (await newStory({ expiresAt: ago(1000) })).id,
    );
    await prisma.highlight.update({
      where: { id: kept },
      data: { coverUrl: cover },
    });
    expect(await file(cover)).toBe(204);
    expect(await file()).toBe(403);
    // Emptied, the highlight is shown to nobody else.
    await prisma.highlightStory.deleteMany({ where: { highlightId: kept } });
    expect(await file(cover)).toBe(403);
    expect(await file(cover, author.cookie)).toBe(204);
  });

  it('not kept in the archive waits for the report on it to be decided before it is erased', async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const unkept = await newAccount();
    await prisma.profile.update({
      where: { id: unkept.id },
      data: { saveStoriesToArchive: false, storyArchiveOffAt: ago(DAY) },
    });
    const own = { profileId: unkept.id, expiresAt: ago(60 * 1000) };
    const [reported, plain] = [await newStory(own), await newStory(own)];
    const { body: report } = await send('post', '/reports', viewer.cookie, {
      targetType: 'STORY',
      targetId: reported.id,
      reason: 'SPAM',
    }).expect(201);
    const night = async () => {
      await app.get(StoryArchiveErasureService).eraseUnkept();
      const left = await prisma.story.findMany({
        where: { profileId: unkept.id },
      });
      return left.map(({ id }) => id);
    };
    const decide = (status: 'REVIEWING' | 'REJECTED') =>
      prisma.report.update({ where: { id: report.id }, data: { status } });

    expect(await night()).toEqual([reported.id]);
    expect(await prisma.story.count({ where: { id: plain.id } })).toBe(0);
    await decide('REVIEWING');
    expect(await night()).toEqual([reported.id]);
    await decide('REJECTED');
    expect(await night()).toEqual([]);
  });

  it('is decided the same for one story and for many at once, whoever looks', async () => {
    const closed = await newAccount();
    await prisma.profile.update({
      where: { id: closed.id },
      data: { privacyLevel: 'PRIVATE' },
    });
    const [follower, asked, friend, blocked, blocking] = [
      await newAccount(),
      await newAccount(),
      await newAccount(),
      await newAccount(),
      await newAccount(),
    ];
    for (const by of [author.id, closed.id]) {
      await createFollow(prisma, follower.id, by);
      await createFollow(prisma, asked.id, by, 'PENDING');
      await createCloseFriend(prisma, by, friend.id);
      await createBlock(prisma, by, blocked.id);
      await createBlock(prisma, blocking.id, by);
    }
    await createFollow(prisma, friend.id, closed.id);

    const ended = { expiresAt: ago(1000) };
    const kinds: { kept?: boolean; data: StoryData }[] = [
      { data: {} },
      { data: ended },
      { kept: true, data: ended },
      { kept: true, data: { ...ended, moderationStatus: 'FLAGGED' } },
      { kept: true, data: { ...ended, moderationStatus: 'HIDDEN' } },
      { kept: true, data: { ...ended, moderationStatus: 'REMOVED' } },
      { kept: true, data: { ...ended, deletedAt: ago(1000) } },
      { data: { scheduledStatus: 'SCHEDULED' } },
      { data: { scheduledStatus: 'CANCELLED' } },
    ];
    const ids: string[] = [];
    for (const profileId of [author.id, closed.id]) {
      for (const isCloseFriendsOnly of [false, true]) {
        for (const { kept, data } of kinds) {
          const { id } = await newStory({
            profileId,
            isCloseFriendsOnly,
            ...data,
          });
          if (kept) await highlight(id, profileId);
          ids.push(id);
        }
      }
    }
    const rows = await prisma.story.findMany({
      where: { id: { in: ids } },
      select: STORY_ACCESS_SELECT,
    });
    const everyone = [
      author,
      closed,
      viewer,
      follower,
      asked,
      friend,
      blocked,
      blocking,
    ].map(({ id }) => id);
    const viewersOf = new Map<string, Set<string>>();
    for (const id of ids) {
      viewersOf.set(id, (await storyViewers(prisma, id, everyone)).viewers);
    }
    const counts: number[] = [];
    for (const who of everyone) {
      const one: string[] = [];
      for (const row of rows) {
        if (await canSeeStory(prisma, row, who)) one.push(row.id);
      }
      const many = await openStories(prisma, who, ids);
      expect([...many.keys()].sort()).toEqual(one.sort());
      expect(ids.filter((id) => viewersOf.get(id)?.has(who)).sort()).toEqual(
        one,
      );
      counts.push(one.length);
    }
    // Of the 18 each has: its own but two removed and two deleted. Of someone
    // else's, for each audience one is in, the running one and the two a
    // highlight holds; of the private one, only to who follows it.
    expect(counts).toEqual([14, 14 + 3, 3, 3 + 3, 3, 6 + 6, 0, 0]);
  });
});
