import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Prisma, ProfileMemberStatus } from '@prisma/client';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { RequestThrottlerGuard } from '../src/common/guards/request-throttler.guard.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { followTeamPlan } from '../src/team/team-plan.js';
import { createUserWithProfile } from './factories/index.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

// Proves against the real database that a team member acting as a Profile has
// the files of what their role shows them and of nothing else, by the cookie
// (the proxy's check of a file) and by a grant in the address (the native
// apps), that a grant on hand ends with the membership, and that the owner of
// the Profile and everyone else have what they had.
describe('Files of a Profile for its team members (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let csrfCookie: string;
  let csrfToken: string;
  const userIds: string[] = [];
  const conversationIds: string[] = [];
  const audioIds: string[] = [];
  type Account = Awaited<ReturnType<typeof newAccount>>;
  let shop: Account;
  let other: Account;
  let editor: Account;
  let administrator: Account;
  // The same two people, acting as the shop.
  let asEditor: string;
  let asAdministrator: string;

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
    method: 'get' | 'post',
    path: string,
    cookie: string,
    body?: object,
  ) =>
    request(app.getHttpServer())
      [method](`/api/v1${path}`)
      .set('x-csrf-token', csrfToken)
      .set('Cookie', [csrfCookie, cookie])
      .send(body);
  const joinShop = async (
    person: Account,
    role: 'ADMINISTRATOR' | 'EDITOR',
  ) => {
    await prisma.profileMember.create({
      data: {
        profileId: shop.id,
        userId: person.user.id,
        role,
        status: 'ACTIVE',
      },
    });
    return sessionOf(
      await send('post', `/profiles/switch/${shop.id}`, person.cookie),
    );
  };

  const newFile = (ext = 'jpg') => `/uploads/${randomUUID()}.${ext}`;
  // The proxy's check of a file: with a cookie, or of a granted address.
  const answerOf = ({ status }: request.Response) => {
    expect([204, 403]).toContain(status);
    return status === 204;
  };
  const byCookie = async (cookie: string, file: string) =>
    answerOf(
      await send('get', '/media/auth-check', cookie).set(
        'x-original-uri',
        file,
      ),
    );
  const checkAddress = async (address: string) =>
    answerOf(
      await request(app.getHttpServer())
        .get('/api/v1/media/auth-check')
        .set('x-original-uri', address),
    );
  const grantsOf = async (
    cookie: string,
    paths: string[],
  ): Promise<string[]> => {
    const { body } = await send('post', '/media/grants', cookie, {
      paths,
    }).expect(200);
    return paths.map((path) => body.urls[path]);
  };
  // Which of the files a session has. Both ways in always answer the same.
  const has = async (cookie: string, ...files: string[]) => {
    const granted = await grantsOf(cookie, files);
    const answers: boolean[] = [];
    for (const [at, file] of files.entries()) {
      answers.push(await byCookie(cookie, file));
      expect(await checkAddress(granted[at]), file).toBe(answers[at]);
    }
    return answers;
  };
  // Of each file, whether the owner, an administrator, an editor and someone
  // else have it.
  const whoHas = async (...files: string[]) => {
    const answers = [
      await has(shop.cookie, ...files),
      await has(asAdministrator, ...files),
      await has(asEditor, ...files),
      await has(other.cookie, ...files),
    ];
    return files.map((_, at) => answers.map((ofOne) => ofOne[at]));
  };
  const EVERYONE = [true, true, true, true];
  const THE_PROFILE = [true, true, true, false];
  const ITS_OWNER = [true, false, false, false];

  const ago = () => new Date(Date.now() - 60_000);
  const newPost = async (
    over: Partial<Prisma.PostUncheckedCreateInput> = {},
    url = newFile(),
  ) => {
    const post = await prisma.post.create({
      data: {
        profileId: shop.id,
        media: { create: { url, type: 'image' } },
        ...over,
      },
    });
    return { id: post.id, url };
  };
  const newStory = async (
    over: Partial<Prisma.StoryUncheckedCreateInput> = {},
  ) => {
    const url = newFile();
    const { id } = await prisma.story.create({
      data: {
        profileId: shop.id,
        url,
        expiresAt: new Date(Date.now() + 3_600_000),
        ...over,
      },
    });
    return { id, url };
  };
  const newMessage = async (
    file: Partial<Prisma.MessageUncheckedCreateInput>,
    avatarUrl?: string,
  ) => {
    const { id } = await prisma.conversation.create({
      data: {
        avatarUrl,
        isGroup: !!avatarUrl,
        participants: {
          create: [{ profileId: shop.id }, { profileId: administrator.id }],
        },
      },
    });
    conversationIds.push(id);
    await prisma.message.create({
      data: { conversationId: id, senderId: shop.id, content: '', ...file },
    });
  };

  beforeAll(async () => {
    // Hundreds of files are asked for in a second, all from one address.
    vi.spyOn(RequestThrottlerGuard.prototype, 'canActivate').mockResolvedValue(
      true,
    );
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
    shop = await newAccount();
    other = await newAccount();
    editor = await newAccount();
    administrator = await newAccount();
    asEditor = await joinShop(editor, 'EDITOR');
    asAdministrator = await joinShop(administrator, 'ADMINISTRATOR');
  });

  afterAll(async () => {
    await prisma?.storedFile.deleteMany({
      where: { profileId: { in: [shop.id, other.id] } },
    });
    await prisma?.audio.deleteMany({ where: { id: { in: audioIds } } });
    await prisma?.conversation.deleteMany({
      where: { id: { in: conversationIds } },
    });
    await prisma?.user.deleteMany({ where: { id: { in: userIds } } });
    await app?.close();
    vi.restoreAllMocks();
  });

  it('has what anyone signed in as the Profile is shown: posts, stories, comments, pictures, covers and music', async () => {
    const { id: postId, url: ofShop } = await newPost();
    const { url: ofOther } = await newPost({ profileId: other.id });
    const { url: story } = await newStory();
    const comment = newFile();
    await prisma.comment.create({
      data: { postId, profileId: other.id, content: '', url: comment },
    });
    const avatar = newFile();
    await prisma.profile.update({ where: { id: other.id }, data: { avatar } });
    const cover = newFile();
    await prisma.highlight.create({
      data: { profileId: shop.id, title: 'Kept', coverUrl: cover },
    });
    const track = newFile('mp3');
    const { id: audioId } = await prisma.audio.create({
      data: { title: 'A', artist: 'B', url: track, duration: 10 },
    });
    audioIds.push(audioId);

    const shown = [ofShop, ofOther, story, comment, avatar, cover, track];
    expect(await whoHas(...shown)).toEqual(shown.map(() => EVERYONE));
    // Nothing the Profile does not see.
    const { url: ofOtherOnly } = await newPost({
      profileId: other.id,
      visibility: 'PRIVATE',
    });
    expect(await whoHas(ofOtherOnly)).toEqual([[false, false, false, true]]);
  });

  it('has what only its author sees: private, archived, scheduled, deleted, hidden by moderation, a story that ended and a comment kept back', async () => {
    const { id: postId } = await newPost();
    const kept = newFile();
    await prisma.comment.create({
      data: {
        postId,
        profileId: administrator.id,
        content: '',
        url: kept,
        hiddenByWords: true,
      },
    });
    const files = [
      await newPost({ visibility: 'PRIVATE' }),
      await newPost({ archivedAt: ago() }),
      await newPost({ scheduledStatus: 'SCHEDULED' }),
      await newPost({ deletedAt: ago() }),
      await newPost({ moderationStatus: 'HIDDEN' }),
      await newStory({ expiresAt: ago() }),
      await newStory({ deletedAt: ago() }),
      await newStory({ scheduledStatus: 'SCHEDULED' }),
      { url: kept },
    ];
    expect(await whoHas(...files.map(({ url }) => url))).toEqual(
      files.map(() => THE_PROFILE),
    );
    // As the lists open to them bring them.
    const archived = await send(
      'get',
      '/users/me/archive/posts?type=POST',
      asEditor,
    ).expect(200);
    expect(JSON.stringify(archived.body)).toContain(files[1].url);
    const deleted = await send(
      'get',
      '/users/me/recently-deleted',
      asEditor,
    ).expect(200);
    expect(JSON.stringify(deleted.body)).toContain(files[3].url);
  });

  it('has none of what the owner keeps: conversations, collections, studio drafts, recordings and exports', async () => {
    const [sent, voice, groupPhoto] = [newFile(), newFile('m4a'), newFile()];
    await newMessage({ url: sent });
    await newMessage({ voiceUrl: voice });
    await newMessage({}, groupPhoto);
    const cover = newFile();
    await prisma.collection.create({
      data: { profileId: shop.id, name: 'Saved', coverUrl: cover },
    });
    const [draft, clip] = [newFile(), newFile('mp4')];
    await prisma.editProject.create({
      data: {
        profileId: shop.id,
        mediaUrl: draft,
        state: {
          version: 3,
          studio: { tracks: [{ clips: [{ type: 'video', fileUrl: clip }] }] },
        },
      },
    });
    const live = randomUUID();
    await prisma.liveStream.create({
      data: {
        hostId: shop.id,
        status: 'ENDED',
        recordingStatus: 'READY',
        replayUrl: `/uploads/${live}/master.m3u8`,
      },
    });

    const kept = [
      sent,
      voice,
      groupPhoto,
      cover,
      draft,
      clip,
      `/uploads/${live}.mp4`,
      `/uploads/${live}/720p_000.ts`,
    ];
    expect(await whoHas(...kept)).toEqual(kept.map(() => ITS_OWNER));
    // The administrator is in those conversations with a Profile of their
    // own: they have the files there, and not as the shop.
    expect(await has(administrator.cookie, sent, voice, groupPhoto)).toEqual([
      true,
      true,
      true,
    ]);
    for (const cookie of [shop.cookie, asEditor]) {
      expect(await byCookie(cookie, '/uploads/exports/data.zip')).toBe(false);
    }
  });

  it('has what they uploaded and nothing uses yet, not what the owner did nor what a deletion left', async () => {
    const stored = async (
      uploadedById: string | null,
      detachedAt: Date | null = null,
    ) => {
      const key = newFile();
      await prisma.storedFile.create({
        data: { key, profileId: shop.id, uploadedById, detachedAt },
      });
      return key;
    };
    const files = [
      await stored(editor.user.id),
      // A Frame the server put together from its clips names nobody.
      await stored(null),
      await stored(shop.user.id),
      await stored(null, new Date()),
      await stored(editor.user.id, new Date()),
      newFile(),
    ];
    const none = files.slice(2).map(() => false);
    expect(await has(shop.cookie, ...files)).toEqual(files.map(() => true));
    expect(await has(asEditor, ...files)).toEqual([true, true, ...none]);
    expect(await has(asAdministrator, ...files)).toEqual([
      false,
      true,
      ...none,
    ]);
  });

  it('opens a file by what shows it to them when a collection or a draft names it too, and never one of a conversation', async () => {
    const { url: saved } = await newPost({ profileId: other.id });
    const { url: edited } = await newPost();
    const [cover, draft, sent] = [newFile(), newFile(), newFile()];
    await prisma.collection.createMany({
      data: [saved, cover].map((coverUrl) => ({
        profileId: shop.id,
        name: 'Saved',
        coverUrl,
      })),
    });
    await prisma.editProject.createMany({
      data: [edited, draft].map((mediaUrl) => ({
        profileId: shop.id,
        mediaUrl,
        state: {},
      })),
    });
    await newMessage({ url: sent });
    // Posts whose address only holds the name of the file, and one a member
    // could have published with the file of a conversation.
    for (const file of [cover, draft]) {
      await newPost(
        { profileId: other.id },
        `https://elsewhere.example${file}`,
      );
    }
    await newPost({}, sent);

    // Anyone else is refused a file that is also of something not theirs.
    expect(await whoHas(saved, edited, cover, draft, sent)).toEqual([
      THE_PROFILE,
      THE_PROFILE,
      ITS_OWNER,
      ITS_OWNER,
      ITS_OWNER,
    ]);
  });

  it('ends with the membership, the grants on hand too, and the owner’s stay', async () => {
    const { url } = await newPost({ archivedAt: ago() });
    const member = await newAccount();
    const session = await joinShop(member, 'EDITOR');
    const [granted] = await grantsOf(session, [url]);
    const [ofOwner] = await grantsOf(shop.cookie, [url]);
    const membership = (data: {
      status: ProfileMemberStatus;
      role?: 'ADMINISTRATOR';
    }) =>
      prisma.profileMember.updateMany({
        where: { profileId: shop.id, userId: member.user.id },
        data,
      });
    const now = async () => [
      await byCookie(session, url),
      await checkAddress(granted),
      await checkAddress(ofOwner),
    ];
    expect(await now()).toEqual([true, true, true]);

    await membership({ status: 'REMOVED' });
    expect(await now()).toEqual([false, false, true]);

    await membership({ status: 'ACTIVE', role: 'ADMINISTRATOR' });
    expect(await now()).toEqual([true, true, true]);

    // The plan the team is part of ended.
    await followTeamPlan(prisma, shop.id);
    expect(await now()).toEqual([false, false, true]);
  });
});
