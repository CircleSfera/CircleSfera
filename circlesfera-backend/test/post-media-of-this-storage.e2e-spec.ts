import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Job, Queue } from 'bullmq';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AIService } from '../src/ai/ai.service.js';
import { AppModule } from '../src/app.module.js';
import { QUEUE_NAMES } from '../src/common/constants/queue-policy.constants.js';
import { ffprobe, runFfmpeg } from '../src/common/media/ffmpeg-runner.js';
import { MediaAuthService } from '../src/media/media-auth.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  STORAGE_PROVIDER,
  type StorageProvider,
} from '../src/uploads/interfaces/storage-provider.interface.js';
import { VideoProcessor } from '../src/uploads/processors/video.processor.js';
import { LocalStorageProvider } from '../src/uploads/providers/local.provider.js';
import { FRAME_ASSEMBLY_JOB } from '../src/uploads/uploads.service.js';
import { createUserWithProfile } from './factories/profile.factory.js';

// The video programs are replaced: what they are given to read is recorded.
vi.mock('../src/common/media/ffmpeg-runner.js', async (actual) => ({
  ...(await actual<typeof import('../src/common/media/ffmpeg-runner.js')>()),
  ffprobe: vi.fn(async () => ({ format: { duration: '20.0' }, streams: [] })),
  runFfmpeg: vi.fn(async () => undefined),
}));

// A post is made only of files of the Profile that shares it, and the server
// reads only files of its own storage, with the storage production uses.
describe('The media of a post (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let csrfCookie: string;
  let csrfToken: string;
  let author: Awaited<ReturnType<typeof newAccount>>;
  let other: Awaited<ReturnType<typeof newAccount>>;
  const describeImage = vi.fn(async () => 'A cat on a sofa');

  const newAccount = async () => {
    const { user, profile } = await createUserWithProfile(prisma);
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({ identifier: user.email, password: 'Password123!' })
      .expect(200);
    const cookie = ((res.get('Set-Cookie') as string[]) ?? [])
      .find((c) => c.startsWith('access_token='))
      ?.split(';')[0] as string;
    const file = async (extension: string) => {
      const key = `/uploads/${randomUUID()}.${extension}`;
      await prisma.storedFile.create({ data: { key, profileId: profile.id } });
      return key;
    };
    return {
      userId: user.id,
      profileId: profile.id,
      cookie,
      video: await file('mp4'),
      image: await file('jpg'),
    };
  };

  const send = (route: string, body: object) =>
    request(app.getHttpServer())
      .post(`/api/v1${route}`)
      .set('Cookie', [csrfCookie, author.cookie])
      .set('x-csrf-token', csrfToken)
      .send(body);
  const share = (type: string, media: Record<string, string>) =>
    send('/posts', { type, media: [{ type: 'video', ...media }] });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(STORAGE_PROVIDER)
      .useValue(new LocalStorageProvider())
      .compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);
    vi.spyOn(
      app.get(AIService, { strict: false }),
      'generateAltText',
    ).mockImplementation(describeImage);

    const csrfRes = await request(app.getHttpServer()).get(
      '/api/v1/csrf-token',
    );
    csrfToken = csrfRes.body.csrfToken as string;
    csrfCookie =
      ((csrfRes.get('Set-Cookie') as string[]) ?? [])
        .find((c) => c.startsWith('x-csrf-token='))
        ?.split(';')[0] ?? '';
    author = await newAccount();
    other = await newAccount();
  });

  afterAll(async () => {
    const people = [author, other];
    await prisma.storedFile.deleteMany({
      where: { profileId: { in: people.map((p) => p.profileId) } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: people.map((p) => p.userId) } },
    });
    await app.close();
  });

  it.each(['POST', 'FRAME'])(
    'a %s of one’s own video is made, and that file is what is read',
    async (type) => {
      vi.mocked(ffprobe).mockClear();
      const res = await share(type, { url: author.video }).expect(201);

      expect(res.body.media[0].url).toBe(author.video);
      expect(vi.mocked(ffprobe).mock.calls.map(([input]) => input)).toEqual([
        path.join(process.cwd(), author.video),
      ]);
    },
  );

  it('no post is made of a file of another Profile, however its address is written, and nothing is read', async () => {
    const before = await prisma.post.count();
    vi.mocked(ffprobe).mockClear();
    const name = path.basename(other.video);
    const own = author.video.replace('.mp4', '');
    const addresses = [
      other.video,
      `${own}/../${name}`,
      `/uploads/./${name}`,
      `${other.video}?a`,
      `${other.video}#a`,
      `/uploads/%2e/${name}`,
      `/uploads\\${name}`,
      `uploads/${name}`,
      `//localhost${other.video}`,
      `http://localhost:5173${other.video}`,
    ];
    for (const type of ['POST', 'FRAME']) {
      for (const url of addresses) {
        const res = await share(type, { url });
        expect([url, res.status, res.body.errorCode]).toEqual([
          url,
          400,
          'FILE_NOT_OWNED',
        ]);
      }
    }
    // The stream and the cover given with it, the same.
    for (const field of ['standardUrl', 'thumbnailUrl']) {
      const res = await share('FRAME', {
        url: author.video,
        [field]: `${own}/../${name}`,
      });
      expect(res.body.errorCode).toBe('FILE_NOT_OWNED');
    }

    expect(ffprobe).not.toHaveBeenCalled();
    expect(await prisma.post.count()).toBe(before);
  });

  it('no post is made of a video kept somewhere else, and nothing is read', async () => {
    vi.mocked(ffprobe).mockClear();
    for (const type of ['POST', 'FRAME']) {
      const res = await share(type, { url: 'https://media.example/a.mp4' });
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('POST_MEDIA_NOT_OURS');
    }
    expect(ffprobe).not.toHaveBeenCalled();
  });

  it('a moment is no cover for a frame whose video is kept somewhere else, and its caption stays too', async () => {
    const { id } = await prisma.post.create({
      data: {
        profileId: author.profileId,
        type: 'FRAME',
        caption: 'before',
        media: {
          create: { url: 'https://media.example/a.mp4', type: 'video' },
        },
      },
    });
    const res = await request(app.getHttpServer())
      .put(`/api/v1/posts/${id}`)
      .set('Cookie', [csrfCookie, author.cookie])
      .set('x-csrf-token', csrfToken)
      .send({ caption: 'after', coverTimeMs: 1000 });

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('POST_MEDIA_NOT_OURS');
    expect(
      await prisma.post.findUnique({
        where: { id },
        select: { caption: true, media: { select: { coverTimeMs: true } } },
      }),
    ).toEqual({ caption: 'before', media: [{ coverTimeMs: null }] });
  });

  it('the cover of a highlight written with this server’s host is the file it is: one’s own is taken, another’s is not', async () => {
    const cover = (address: string) =>
      send('/highlights', {
        title: 'Trip',
        coverUrl: `http://localhost:5173${address}`,
        storyIds: [],
      });
    const res = await cover(author.image).expect(201);
    expect(res.body.coverUrl).toBe(author.image);
    expect((await cover(other.image)).body.errorCode).toBe('FILE_NOT_OWNED');
  });

  it('a draft that starts with a song of the library is saved, and the song stays open to everyone', async () => {
    const file = `/uploads/${randomUUID()}.mp3`;
    const url = `http://localhost:5173${file}`;
    const song = await prisma.audio.create({
      data: { title: 'Song', artist: 'Artist', url, duration: 30 },
    });
    const draft = (clip: object) =>
      send('/edits', {
        mediaUrl: url,
        state: { version: 3, studio: { tracks: [{ clips: [clip] }] } },
      });
    try {
      const clip = { id: 'c', type: 'audio', audioId: song.id, fileUrl: url };
      await draft(clip).expect(201);
      const media = app.get(MediaAuthService, { strict: false });
      expect(
        await media.isAccessAllowed(file, other.userId, other.profileId),
      ).toBe(true);

      const res = await draft({ ...clip, audioId: undefined });
      expect(res.body.errorCode).toBe('FILE_NOT_OWNED');
    } finally {
      await prisma.audio.delete({ where: { id: song.id } });
    }
  });

  it('only the media of a clip of one’s own is given to be captioned', async () => {
    const ai = app.get(AIService, { strict: false });
    const read = vi.spyOn(ai, 'transcribeAudio').mockResolvedValue([]);
    vi.spyOn(ai, 'isConfigured').mockReturnValue(true);
    // A draft saved before its files were asked about.
    const draft = await prisma.editProject.create({
      data: {
        profileId: author.profileId,
        mediaUrl: author.video,
        state: {
          version: 3,
          studio: {
            tracks: [
              {
                clips: [
                  { id: 'text', type: 'text', fileUrl: other.video },
                  { id: 'other', type: 'video', fileUrl: other.video },
                  { id: 'own', type: 'video', fileUrl: author.video },
                ],
              },
            ],
          },
        },
      },
    });
    const captions = async (clipId: string) =>
      (await send(`/edits/${draft.id}/captions`, { clipId })).body;
    expect((await captions('text')).errorCode).toBe('EDIT_CLIP_NOT_FOUND');
    expect((await captions('other')).errorCode).toBe('FILE_NOT_OWNED');
    expect(await captions('own')).toMatchObject({ status: 'queued' });
    // Asked for in order: one queued before would have been read before.
    await vi.waitFor(() => expect(read.mock.calls).toEqual([[author.video]]), {
      timeout: 15_000,
      interval: 100,
    });
  });

  it('a Frame put together for someone whose account is gone meanwhile is the Profile’s, with nobody as who asked for it', async () => {
    const gone = await newAccount();
    await prisma.user.delete({ where: { id: gone.userId } });
    const store = app.get<StorageProvider>(STORAGE_PROVIDER, { strict: false });
    const input = path.join(process.cwd(), author.video);
    // The programs, for this clip only: others may be running for the queue.
    const probed = vi.mocked(ffprobe).getMockImplementation();
    const ran = vi.mocked(runFfmpeg).getMockImplementation();
    vi.mocked(ffprobe).mockImplementation(async (file, ...rest) =>
      file === input
        ? { format: { duration: '20.0' }, streams: [{ codec_type: 'video' }] }
        : (probed?.(file, ...rest) ?? {}),
    );
    vi.mocked(runFfmpeg).mockImplementation(async (args, ...rest) => {
      const output = args.at(-1) as string;
      if (output.endsWith('frame.mp4')) await fs.writeFile(output, 'frame');
      else await ran?.(args, ...rest);
    });
    const put = async (userId: string) => {
      const { url } = (await app
        .get(VideoProcessor, { strict: false })
        .process({
          name: FRAME_ASSEMBLY_JOB,
          data: {
            profileId: author.profileId,
            userId,
            clips: [{ url: author.video, startMs: 0, endMs: 20_000 }],
          },
        } as unknown as Job<{ url: string }>)) as { url: string };
      await store.delete(url);
      return prisma.storedFile.findUnique({
        where: { key: url },
        select: { profileId: true, uploadedById: true },
      });
    };
    try {
      const { profileId } = author;
      expect(await put(gone.userId)).toEqual({ profileId, uploadedById: null });
      expect(await put(author.userId)).toEqual({
        profileId,
        uploadedById: author.userId,
      });
    } finally {
      if (probed) vi.mocked(ffprobe).mockImplementation(probed);
      if (ran) vi.mocked(runFfmpeg).mockImplementation(ran);
    }
  });

  it('a stored picture is described only to the Profile it belongs to', async () => {
    await send('/ai/alt-text', { imageUrl: author.image }).expect(201);
    expect(describeImage).toHaveBeenCalledTimes(1);

    const res = await send('/ai/alt-text', { imageUrl: other.image });
    expect([res.status, res.body.errorCode]).toEqual([400, 'FILE_NOT_OWNED']);
    expect(describeImage).toHaveBeenCalledTimes(1);
  });

  it('a waiting job that names no stored file fails at its first try, and the next one runs', async () => {
    const videos = app.get<Queue>(
      getQueueToken(QUEUE_NAMES.VIDEO_TRANSCODING),
      { strict: false },
    );
    vi.mocked(ffprobe).mockClear();
    vi.mocked(runFfmpeg).mockClear();
    const options = { attempts: 3, backoff: { type: 'fixed', delay: 50 } };
    const refused = await videos.add(
      'transcode',
      { url: `/uploads/a/../${path.basename(other.video)}` },
      options,
    );
    // No stream comes out of the replaced programs, so this one does not end
    // well either: that they were started on its file is what is looked at.
    const run = await videos.add('transcode', { url: author.video }, options);
    try {
      await vi.waitFor(
        async () => {
          expect(await refused.getState()).toBe('failed');
          expect(vi.mocked(ffprobe).mock.calls.map(([i]) => i)).toContain(
            path.join(process.cwd(), author.video),
          );
        },
        { timeout: 15_000, interval: 100 },
      );
      const ended = await videos.getJob(refused.id as string);
      expect(ended?.attemptsMade).toBe(1);
      const theirs = path.basename(other.video);
      expect(
        vi
          .mocked(ffprobe)
          .mock.calls.filter(([input]) => input.includes(theirs)),
      ).toEqual([]);
    } finally {
      await vi.waitFor(
        async () =>
          expect(['failed', 'completed']).toContain(await run.getState()),
        { timeout: 15_000, interval: 100 },
      );
      await refused.remove();
      await run.remove();
    }
  });
});
