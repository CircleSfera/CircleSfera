import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Prisma } from '@prisma/client';
import type { Job } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildMediaCreateInput } from '../src/common/utils/media-lifecycle.util.js';
import { MaintenanceService } from '../src/maintenance/maintenance.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { VideoProcessor } from '../src/uploads/processors/video.processor.js';
import { LocalStorageProvider } from '../src/uploads/providers/local.provider.js';
import { StoredFilesService } from '../src/uploads/services/stored-files.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

// A video is published and its stream is made by two different processes, in
// either order or at once. Whether the published row ends with its stream
// depends on what each transaction sees of the other, which only a real
// database can tell.
describe('A video published while its stream is made (e2e)', () => {
  const prisma = new PrismaService(process.env.DATABASE_URL ?? '');
  const storage = new LocalStorageProvider();
  const storedFiles = new StoredFilesService(
    prisma,
    { inUse: async () => new Set<string>() } as never,
    storage,
  );
  const processor = new VideoProcessor(prisma, storage, undefined, storedFiles);
  const id = uniqueSuffix();
  const folders: string[] = [];
  let userId = '';
  let profileId = '';

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: {
        email: `stream_${id}@example.com`,
        profiles: { create: { username: `stream${id}` } },
      },
      select: { id: true, profiles: { select: { id: true } } },
    });
    userId = user.id;
    profileId = user.profiles[0].id;
  });

  afterAll(async () => {
    for (const folder of folders) {
      fs.rmSync(folder, { recursive: true, force: true });
    }
    const urls = folders.map(
      (folder) => `/uploads/${path.basename(folder)}.mp4`,
    );
    await prisma.media.deleteMany({ where: { url: { in: urls } } });
    await prisma.storedFile.deleteMany({ where: { key: { in: urls } } });
    await prisma.story.deleteMany({ where: { profileId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  });

  // A stored video; `finish` leaves its stream and cover on the disk, as
  // ffmpeg does, and runs the job that gives them to the rows.
  const video = () => {
    const name = randomUUID();
    const folder = path.join(process.cwd(), 'uploads', name);
    folders.push(folder);
    const url = `/uploads/${name}.mp4`;
    return {
      url,
      stream: {
        standardUrl: `/uploads/${name}/master.m3u8`,
        thumbnailUrl: `/uploads/${name}/thumb.jpg`,
      },
      finish: () => {
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(path.join(folder, 'thumb.jpg'), 'image');
        fs.writeFileSync(path.join(folder, 'master.m3u8'), '#EXTM3U');
        return processor.process({
          id: name,
          name: 'transcode',
          data: { url },
        } as Job<{ url: string }>);
      },
    };
  };

  // Writes a story as it is published; `beforeRows` runs once its stream was
  // looked for and before its rows are written.
  const publish = (url: string, beforeRows: () => Promise<void>) =>
    prisma.$transaction(
      async (tx) => {
        const stream = (await storedFiles.streamsOf(tx, [url])).get(url);
        await beforeRows();
        const media = await tx.media.create({
          data: buildMediaCreateInput({ type: 'video', url, ...stream }),
        });
        return tx.story.create({
          data: {
            profileId,
            url,
            ...stream,
            mediaType: 'video',
            mediaId: media.id,
            expiresAt: new Date(Date.now() + 60_000),
          },
        });
      },
      { timeout: 20_000 },
    );

  const shown = (storyId: string) =>
    prisma.story.findUniqueOrThrow({
      where: { id: storyId },
      select: {
        standardUrl: true,
        thumbnailUrl: true,
        media: {
          select: { status: true, standardUrl: true, thumbnailUrl: true },
        },
      },
    });

  // The job that asks again, on one server or another: it is given a queue
  // that says what it was asked for. `haveRead` answers once every server
  // running at the same time has read which videos wait.
  const server = (haveRead: () => Promise<void> = async () => {}) => {
    const asked: string[] = [];
    const maintenance = new MaintenanceService(
      {
        media: {
          findMany: async (args: Prisma.MediaFindManyArgs) => {
            const rows = await prisma.media.findMany(args);
            await haveRead();
            return rows;
          },
          updateManyAndReturn: (args: Prisma.MediaUpdateManyAndReturnArgs) =>
            prisma.media.updateManyAndReturn(args),
          updateMany: (args: Prisma.MediaUpdateManyArgs) =>
            prisma.media.updateMany(args),
        },
        storedFile: prisma.storedFile,
      } as never,
      {
        isVideoQueueClear: async () => true,
        recoverTranscode: async (url: string) => {
          asked.push(url);
          return true;
        },
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { asked, run: () => maintenance.recoverVideoStreams() };
  };

  it('published long ago without its stream, is asked for once by two servers at a time, and gets it', async () => {
    const videos = Array.from({ length: 12 }, video);
    const [first] = videos;
    const justPublished = video();
    // Before any other row of the database: the oldest are taken first.
    const longAgo = new Date(0);
    const stories: string[] = [];
    for (const { url } of [...videos, justPublished]) {
      await storedFiles.record([url], { profileId });
      stories.push((await publish(url, async () => {})).id);
    }
    const urls = videos.map(({ url }) => url);
    await prisma.media.updateMany({
      where: { url: { in: urls } },
      data: { updatedAt: longAgo },
    });

    let reading = 2;
    let release = () => {};
    const bothRead = new Promise<void>((resolve) => {
      release = resolve;
    });
    const haveRead = () => {
      if (--reading === 0) release();
      return bothRead;
    };
    const servers = [server(haveRead), server(haveRead)];
    await Promise.all(servers.map(({ run }) => run()));
    const asked = servers
      .flatMap((s) => s.asked)
      .filter((url) => [...urls, justPublished.url].includes(url));
    // Each old one once, whichever server took it; the new one by none.
    expect(asked.sort()).toEqual([...urls].sort());

    // Looked at a moment ago, they are not asked for again.
    const next = server();
    await next.run();
    expect(next.asked.filter((url) => urls.includes(url))).toEqual([]);

    // One marked FAILED with nobody having tried is asked for too; one that
    // says why it failed is not.
    const [untried, tried] = urls;
    await prisma.media.updateMany({
      where: { url: { in: [untried, tried] } },
      data: { status: 'FAILED', updatedAt: longAgo },
    });
    await prisma.media.updateMany({
      where: { url: tried },
      data: { failureReason: 'ffmpeg exited with code 1', updatedAt: longAgo },
    });
    const later = server();
    await later.run();
    expect(later.asked.filter((url) => urls.includes(url))).toEqual([untried]);

    // The job it asks for finds the stream made and gives it to the row.
    await first.finish();
    expect(await shown(stories[0])).toEqual({
      ...first.stream,
      media: { status: 'READY', ...first.stream },
    });
  });

  it('is published with several others though the storage never answers, within the time of a transaction', async () => {
    const silent = new StoredFilesService(
      prisma,
      { inUse: async () => new Set<string>() } as never,
      {
        ownsUrl: () => true,
        findHlsArtifacts: () => new Promise(() => {}),
      } as never,
    );
    const urls = [video(), video(), video(), video()].map(({ url }) => url);

    // With the time a transaction is given when none is asked for.
    const written = await prisma.$transaction(async (tx) => {
      const streams = await silent.streamsOf(tx, urls);
      expect(streams.size).toBe(0);
      return tx.media.createMany({
        data: urls.map((url) => buildMediaCreateInput({ type: 'video', url })),
      });
    });
    expect(written.count).toBe(4);
  });

  it('has its stream when it was made before the video was published', async () => {
    const { url, stream, finish } = video();
    await finish();

    const story = await publish(url, async () => {});

    expect(await shown(story.id)).toEqual({
      ...stream,
      media: { status: 'READY', ...stream },
    });
  });

  it('has its stream when it is made after the video was published', async () => {
    const { url, stream, finish } = video();
    const story = await publish(url, async () => {});
    expect(story.standardUrl).toBeNull();

    await finish();

    expect(await shown(story.id)).toEqual({
      ...stream,
      media: { status: 'READY', ...stream },
    });
  });

  it('has its stream when it is made while the video is being published', async () => {
    const { url, stream, finish } = video();
    let finishing: Promise<unknown> = Promise.resolve();
    let finished = false;

    const story = await publish(url, async () => {
      // The stream was not there when it was looked for, and is made before
      // the rows can be seen by anyone else.
      finishing = finish().then(() => {
        finished = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      // It waits for these rows instead of finding none.
      expect(finished).toBe(false);
    });
    expect(story.standardUrl).toBeNull();
    await finishing;

    expect(await shown(story.id)).toEqual({
      ...stream,
      media: { status: 'READY', ...stream },
    });
  });
});
