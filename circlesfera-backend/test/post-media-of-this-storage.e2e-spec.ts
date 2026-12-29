import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AIService } from '../src/ai/ai.service.js';
import { AppModule } from '../src/app.module.js';
import { QUEUE_NAMES } from '../src/common/constants/queue-policy.constants.js';
import { ffprobe, runFfmpeg } from '../src/common/media/ffmpeg-runner.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { STORAGE_PROVIDER } from '../src/uploads/interfaces/storage-provider.interface.js';
import { LocalStorageProvider } from '../src/uploads/providers/local.provider.js';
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
