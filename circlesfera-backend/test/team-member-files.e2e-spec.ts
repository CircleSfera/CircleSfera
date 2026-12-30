import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Prisma, ProfileMemberStatus } from '@prisma/client';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { ownWebOrigins } from '../src/common/config/origin.config.js';
import { RequestThrottlerGuard } from '../src/common/guards/request-throttler.guard.js';
import { MediaAuthService } from '../src/media/media-auth.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { followTeamPlan } from '../src/team/team-plan.js';
import { STORAGE_PROVIDER } from '../src/uploads/interfaces/storage-provider.interface.js';
import { LocalStorageProvider } from '../src/uploads/providers/local.provider.js';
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
    method: 'get' | 'post' | 'put',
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
    })
      // The storage of this server, whatever the environment names.
      .overrideProvider(STORAGE_PROVIDER)
      .useValue(new LocalStorageProvider())
      .compile();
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
      // From before uploaders were recorded, or of one whose account is gone.
      await stored(null),
      await stored(shop.user.id),
      await stored(null, new Date()),
      await stored(editor.user.id, new Date()),
      newFile(),
    ];
    const none = files.slice(1).map(() => false);
    expect(await has(shop.cookie, ...files)).toEqual(files.map(() => true));
    expect(await has(asEditor, ...files)).toEqual([true, ...none]);
    expect(await has(asAdministrator, ...files)).toEqual([false, ...none]);
    // Once something shown to them uses it, they have it.
    await newPost({}, files[1]);
    expect(await whoHas(files[1])).toEqual([EVERYONE]);
  });

  it('has the music and the posts whose address is kept with a host of this server, not with another', async () => {
    const [host] = ownWebOrigins(app.get(ConfigService));
    const [track, art, elsewhere] = [newFile('mp3'), newFile(), newFile('mp3')];
    for (const [url, thumbnailUrl] of [
      [`${host}${track}`, `${host}${art}`],
      [`https://elsewhere.example${elsewhere}`, undefined],
    ] as const) {
      const { id } = await prisma.audio.create({
        data: { title: 'A', artist: 'B', url, thumbnailUrl, duration: 10 },
      });
      audioIds.push(id);
    }
    const posted = newFile();
    await newPost({}, `${host}${posted}`);
    expect(await whoHas(track, art, posted, elsewhere)).toEqual([
      EVERYONE,
      EVERYONE,
      EVERYONE,
      [true, false, false, true],
    ]);
  });

  it('is asked only of the rows whose address is that of the file here, for them and for anyone', async () => {
    const elsewhere = (file: string) => `https://elsewhere.example${file}`;
    // What the shop keeps stays closed, whatever holds the name of its file.
    const [groupPhoto, clip, picture] = [newFile(), newFile('mp4'), newFile()];
    await newMessage({}, groupPhoto);
    await newMessage({}, picture);
    await prisma.editProject.create({
      data: {
        profileId: shop.id,
        mediaUrl: newFile('mp4'),
        state: {
          version: 3,
          studio: { tracks: [{ clips: [{ type: 'video', fileUrl: clip }] }] },
        },
      },
    });
    for (const file of [groupPhoto, clip]) {
      await newPost({ profileId: other.id }, elsewhere(file));
    }
    await prisma.profile.update({
      where: { id: other.id },
      data: { avatar: elsewhere(picture) },
    });
    expect(await whoHas(groupPhoto, clip, picture)).toEqual([
      ITS_OWNER,
      ITS_OWNER,
      ITS_OWNER,
    ]);

    // And what it shows stays shown.
    const posts = [await newPost(), await newPost(), await newPost()];
    await prisma.editProject.create({
      data: {
        profileId: other.id,
        mediaUrl: elsewhere(posts[0].url),
        state: {},
      },
    });
    await newPost(
      { profileId: other.id, visibility: 'PRIVATE' },
      elsewhere(posts[1].url),
    );
    await newPost(
      { profileId: other.id, moderationStatus: 'REMOVED' },
      elsewhere(posts[2].url),
    );
    expect(await whoHas(...posts.map(({ url }) => url))).toEqual(
      posts.map(() => EVERYONE),
    );

    // An address kept earlier with a host of this server is the file's.
    const kept = [newFile(), newFile()];
    await newPost(
      { visibility: 'PRIVATE' },
      `https://localhost.:8443${kept[0]}`,
    );
    await prisma.editProject.create({
      data: {
        profileId: shop.id,
        mediaUrl: `http://localhost:5173${kept[1]}`,
        state: {},
      },
    });
    expect(await whoHas(...kept)).toEqual([THE_PROFILE, ITS_OWNER]);
  });

  it('stays closed when all that uses it is an older row with its address written in another way', async () => {
    const forms = [
      (file: string) => `https://elsewhere.example${file}`,
      (file: string) => `${file}?v=1`,
    ];
    for (const written of forms) {
      const [sent, posted, draft, shown] = [
        newFile(),
        newFile(),
        newFile(),
        newFile(),
      ];
      await newMessage({ url: written(sent) });
      await newPost({ visibility: 'PRIVATE' }, written(posted));
      await prisma.editProject.create({
        data: { profileId: shop.id, mediaUrl: written(draft), state: {} },
      });
      await newPost({}, written(shown));
      expect(await whoHas(sent, posted, draft, shown)).toEqual([
        ITS_OWNER,
        ITS_OWNER,
        ITS_OWNER,
        // Nothing of it is known to be open to a member.
        [true, false, false, true],
      ]);
      // The other side of the conversation has what they were sent.
      expect(await has(administrator.cookie, sent, posted, draft)).toEqual([
        true,
        false,
        false,
      ]);
    }
  });

  it('has a song of the audio library, as anyone, though someone’s draft starts with it and plays it', async () => {
    const song = newFile('mp3');
    const { id } = await prisma.audio.create({
      data: { title: 'A', artist: 'B', url: song, duration: 10 },
    });
    audioIds.push(id);
    const playing = { type: 'audio', audioId: id, fileUrl: song };
    for (const by of [other, shop]) {
      await prisma.editProject.create({
        data: {
          profileId: by.id,
          mediaUrl: song,
          state: { version: 3, studio: { tracks: [{ clips: [playing] }] } },
        },
      });
    }
    expect(await whoHas(song)).toEqual([EVERYONE]);
  });

  describe('making something of a file', () => {
    // One the owner uploaded for the shop, as any of its files.
    const ofShop = async (ext = 'jpg', uploadedById = shop.user.id) => {
      const key = newFile(ext);
      await prisma.storedFile.create({
        data: { key, profileId: shop.id, uploadedById },
      });
      return key;
    };
    const draftOf = (mediaUrl: string) =>
      prisma.editProject.create({
        data: { profileId: shop.id, mediaUrl, state: {} },
      });
    const refused = async (sent: request.Test) => {
      const { status, body } = await sent;
      expect(body.errorCode).toBe('FILE_NOT_OWNED');
      expect(status).toBe(400);
    };
    const image = (url: string) => ({
      type: 'POST',
      media: [{ url, type: 'image' }],
    });
    const frameOf = (url: string) => ({
      clips: [{ url, startMs: 0, endMs: 20_000 }],
    });

    it('puts no Frame together from the video of a conversation, which its owner may', async () => {
      const [sent, own] = [await ofShop('mp4'), await ofShop('mp4')];
      await newMessage({ url: sent });
      await prisma.storedFile.update({
        where: { key: own },
        data: { uploadedById: editor.user.id },
      });
      await refused(send('post', '/uploads/frames', asEditor, frameOf(sent)));
      const layer = await ofShop();
      await newMessage({ url: layer });
      await refused(
        send('post', '/uploads/frames', asEditor, {
          ...frameOf(own),
          layerUrl: layer,
        }),
      );
      await send('post', '/uploads/frames', asEditor, frameOf(own)).expect(202);
      await send('post', '/uploads/frames', shop.cookie, frameOf(sent)).expect(
        202,
      );
    });

    it('names no file of a studio draft in a post, a story, a comment or as a cover, however it is written', async () => {
      const draft = await ofShop();
      await draftOf(draft);
      const { id: postId } = await newPost();
      const [host] = ownWebOrigins(app.get(ConfigService));
      const own = await ofShop('mp4', editor.user.id);
      for (const file of [draft, `${host}${draft}`]) {
        await refused(send('post', '/posts', asEditor, image(file)));
        await refused(
          send('post', '/stories', asEditor, { url: file, mediaType: 'image' }),
        );
        await refused(
          send('post', '/stories', asEditor, {
            url: own,
            mediaType: 'video',
            overlayUrl: file,
          }),
        );
        for (const slot of ['url', 'voiceUrl']) {
          await refused(
            send('post', `/posts/${postId}/comments`, asEditor, {
              content: 'a',
              [slot]: file,
            }),
          );
        }
      }
      await refused(
        send('post', '/posts', asEditor, {
          type: 'FRAME',
          media: [{ url: own, type: 'video' }],
          coverImageUrl: draft,
        }),
      );
      expect(await whoHas(draft)).toEqual([ITS_OWNER]);

      // Published by the owner, it is shown to them as to anyone.
      await send('post', '/posts', shop.cookie, image(draft)).expect(201);
      expect((await whoHas(draft))[0].slice(0, 3)).toEqual([true, true, true]);
    });

    it('is not the picture of the Profile when it is of a draft, unless the owner makes it so', async () => {
      const draft = await ofShop();
      await draftOf(draft);
      await refused(
        send('put', '/profiles/me', asAdministrator, { avatar: draft }),
      );
      expect(await whoHas(draft)).toEqual([ITS_OWNER]);

      await send('put', '/profiles/me', shop.cookie, { avatar: draft }).expect(
        200,
      );
      expect((await whoHas(draft))[0].slice(0, 3)).toEqual([true, true, true]);
      // Sent back as it is, or one of their own, it is taken.
      const own = await ofShop('jpg', administrator.user.id);
      for (const avatar of [draft, own]) {
        await send('put', '/profiles/me', asAdministrator, { avatar }).expect(
          200,
        );
      }
      expect(await whoHas(own)).toEqual([EVERYONE]);
    });

    it('publishes what they uploaded, seen by them before and by all after', async () => {
      const own = await ofShop('jpg', editor.user.id);
      expect(await has(asEditor, own)).toEqual([true]);
      await send('post', '/posts', asEditor, image(own)).expect(201);
      expect(await whoHas(own)).toEqual([EVERYONE]);
    });

    it('changes the cover of a Frame to one of theirs, asked about while no transaction holds the Frame', async () => {
      const { id } = await prisma.post.create({
        data: {
          profileId: shop.id,
          type: 'FRAME',
          media: { create: { url: newFile('mp4'), type: 'video' } },
        },
      });
      const [own, draft] = [
        await ofShop('jpg', editor.user.id),
        await ofShop(),
      ];
      await draftOf(draft);
      const media = app.get(MediaAuthService, { strict: false });
      const mayUse = media.mayMemberUse.bind(media);
      const asked = vi
        .spyOn(media, 'mayMemberUse')
        .mockImplementation(async (...of) => {
          // Work left from the change before may hold it for a moment. The
          // request that asks would hold it until it is answered: that fails.
          await prisma.$transaction([
            prisma.$executeRaw`SET LOCAL lock_timeout = '2s'`,
            prisma.$queryRaw`SELECT id FROM "posts" WHERE id = ${id} FOR UPDATE`,
          ]);
          return mayUse(...of);
        });
      try {
        const cover = (coverImageUrl: string) =>
          send('put', `/posts/${id}`, asEditor, { coverImageUrl });
        await cover(own).expect(200);
        await refused(cover(draft));
        expect(asked.mock.calls.map(([address]) => address)).toEqual([
          own,
          draft,
        ]);
      } finally {
        asked.mockRestore();
      }
      expect(
        await prisma.postMedia.findFirst({
          where: { postId: id },
          select: { coverImageUrl: true, thumbnailUrl: true },
        }),
      ).toEqual({ coverImageUrl: own, thumbnailUrl: own });
    });

    it('is refused a file of the Profile named from their own, with a host of this server too', async () => {
      const draft = await ofShop();
      await draftOf(draft);
      const [host] = ownWebOrigins(app.get(ConfigService));
      for (const file of [draft, `${host}${draft}`]) {
        await refused(send('post', '/posts', editor.cookie, image(file)));
      }
      expect(await has(asEditor, draft)).toEqual([false]);
    });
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
