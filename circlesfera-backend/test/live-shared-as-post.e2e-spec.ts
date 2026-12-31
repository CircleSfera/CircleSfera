import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RemoveLiveUseCase } from '../src/admin/use-cases/content/commands/remove-live.use-case.js';
import { LiveRecordingsService } from '../src/live/recording/live-recordings.service.js';
import { MediaAuthService } from '../src/media/media-auth.service.js';
import { PostPublishingService } from '../src/posts/post-publishing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { RiskDetectorService } from '../src/trust/risk-detector.service.js';
import { StoredFilesService } from '../src/uploads/services/stored-files.service.js';
import type { UploadsService } from '../src/uploads/uploads.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

// Sharing the recording of a live makes a post of it and takes it from the
// live in one transaction. That two requests at once make one post, and that
// one refused makes none, only a real database can tell.
describe('The recording of a live shared as a post (e2e)', () => {
  const prisma = new PrismaService(process.env.DATABASE_URL ?? '');
  const id = uniqueSuffix();
  const storage = { ownsUrl: (url: string) => url.startsWith('/uploads/') };
  const storedFiles = new StoredFilesService(
    prisma,
    { inUse: async () => new Set<string>() } as never,
    storage as never,
  );
  const people: Record<'host' | 'viewer', { user: string; profile: string }> = {
    host: { user: '', profile: '' },
    viewer: { user: '', profile: '' },
  };
  // Only what sharing goes through: nothing outside is asked.
  const posts = Object.assign(Object.create(PostPublishingService.prototype), {
    prisma,
    storedFiles,
    uploads: storage,
    systemSettings: { isEnabled: async () => true },
    aiService: { moderateContent: async () => ({ flagged: false }) },
    postDistributionService: {
      recordPublished: vi.fn(),
      sendRecorded: vi.fn(),
    },
    logger: { warn: vi.fn() },
  }) as PostPublishingService;
  const recordings = new LiveRecordingsService(
    prisma,
    {} as UploadsService,
    posts,
  );
  const media = new MediaAuthService(prisma, storedFiles);

  beforeAll(async () => {
    for (const who of ['host', 'viewer'] as const) {
      const user = await prisma.user.create({
        data: {
          email: `live_${who}_${id}@example.com`,
          profiles: { create: { username: `${who}${id}` } },
        },
        select: { id: true, profiles: { select: { id: true } } },
      });
      people[who] = { user: user.id, profile: user.profiles[0].id };
    }
  });

  afterAll(async () => {
    await prisma.storedFile.deleteMany({
      where: { profileId: people.host.profile },
    });
    await prisma.user.deleteMany({
      where: { id: { in: [people.host.user, people.viewer.user] } },
    });
    await prisma.$disconnect();
  });

  const recorded = async (
    over: Pick<
      Prisma.LiveStreamUncheckedCreateInput,
      'audience' | 'endedByStaff'
    > = {},
  ) => {
    const name = randomUUID();
    await prisma.storedFile.create({
      data: {
        key: `/uploads/${name}.mp4`,
        profileId: people.host.profile,
      },
    });
    const live = await prisma.liveStream.create({
      data: {
        hostId: people.host.profile,
        title: 'Sunday chat',
        status: 'ENDED',
        endedAt: new Date(),
        recordingStatus: 'READY',
        replayUrl: `/uploads/${name}/master.m3u8`,
        thumbnailUrl: `/uploads/${name}/thumb.jpg`,
        ...over,
      },
      select: { id: true },
    });
    return { id: live.id, name };
  };
  const seenBy = (who: 'host' | 'viewer', file: string) =>
    media.isAccessAllowed(file, people[who].user, people[who].profile);

  it('is the host’s only until shared, and then whoever the post is for', async () => {
    const live = await recorded();
    const files = [
      `/uploads/${live.name}.mp4`,
      `/uploads/${live.name}/720p_000.ts`,
    ];
    for (const file of files) {
      expect(await seenBy('host', file)).toBe(true);
      expect(await seenBy('viewer', file)).toBe(false);
    }

    const { postId } = await recordings.publish(people.host.profile, live.id);

    const post = await prisma.post.findUniqueOrThrow({
      where: { id: postId ?? '' },
      include: { media: true, fromLive: true },
    });
    expect(post).toMatchObject({
      profileId: people.host.profile,
      type: 'FRAME',
      caption: 'Sunday chat',
      media: [
        {
          url: files[0],
          standardUrl: `/uploads/${live.name}/master.m3u8`,
          thumbnailUrl: `/uploads/${live.name}/thumb.jpg`,
        },
      ],
      fromLive: { id: live.id, recordingStatus: 'NONE', replayUrl: null },
    });
    for (const file of files) expect(await seenBy('viewer', file)).toBe(true);
  });

  it('is shared though another storage is in use: a recording is kept on this server', async () => {
    const elsewhere = {
      ownsUrl: (url: string) => url.startsWith('https://cdn.example/'),
    };
    const files = new StoredFilesService(
      prisma,
      { inUse: async () => new Set<string>() } as never,
      elsewhere as never,
    );
    const live = await recorded();
    const { postId } = await new LiveRecordingsService(
      prisma,
      {} as UploadsService,
      Object.assign(Object.create(posts), {
        uploads: elsewhere,
        storedFiles: files,
      }) as PostPublishingService,
    ).publish(people.host.profile, live.id);
    expect(
      await prisma.postMedia.findFirst({
        where: { postId: postId ?? '' },
        select: { url: true },
      }),
    ).toEqual({ url: `/uploads/${live.name}.mp4` });
  });

  it('makes no post of a live for close friends, for others to see', async () => {
    const live = await recorded({ audience: 'CLOSE_FRIENDS' });
    await expect(
      recordings.publish(people.host.profile, live.id),
    ).rejects.toMatchObject({ status: 409 });
    expect(await seenBy('viewer', `/uploads/${live.name}.mp4`)).toBe(false);
  });

  it('makes one post of it however many times it is asked for at once', async () => {
    const live = await recorded();
    const asked = await Promise.allSettled(
      [1, 2, 3].map(() => recordings.publish(people.host.profile, live.id)),
    );
    // One that came later may be answered with the post of the first.
    const made = asked.flatMap((one) =>
      one.status === 'fulfilled' ? [one.value.postId] : [],
    );
    expect(new Set(made).size).toBe(1);
    expect(
      await prisma.postMedia.count({
        where: { url: `/uploads/${live.name}.mp4` },
      }),
    ).toBe(1);
  });

  it('counts who reports a live among those who report its host', async () => {
    const live = await recorded();
    await prisma.report.create({
      data: {
        reporterId: people.viewer.profile,
        targetType: 'LIVE',
        targetId: live.id,
      },
    });
    const detector = new RiskDetectorService(prisma, {} as never, {} as never);
    // Read by the evaluation of a Profile, which writes: only the count here.
    const reporters = await (
      detector as unknown as {
        distinctReportersLastWeek(
          profile: string,
          user: string,
        ): Promise<number>;
      }
    ).distinctReportersLastWeek(people.host.profile, people.host.user);
    expect(reporters).toBe(1);
    await prisma.report.deleteMany({ where: { targetId: live.id } });
  });

  it('lets staff see one shared from a private account only while a report of it is open', async () => {
    const live = await recorded();
    await recordings.publish(people.host.profile, live.id);
    const file = `/uploads/${live.name}.mp4`;
    const seenByStaff = () =>
      media.isAccessAllowed(file, null, null, async (what) => what === 'live');
    await prisma.profile.update({
      where: { id: people.host.profile },
      data: { privacyLevel: 'PRIVATE' },
    });
    try {
      expect(await seenByStaff()).toBe(false);
      const report = await prisma.report.create({
        data: { targetType: 'LIVE', targetId: live.id },
      });
      expect(await seenByStaff()).toBe(true);
      await prisma.report.update({
        where: { id: report.id },
        data: { status: 'REJECTED' },
      });
      expect(await seenByStaff()).toBe(false);
      expect(await seenBy('viewer', file)).toBe(false);
    } finally {
      await prisma.report.deleteMany({ where: { targetId: live.id } });
      await prisma.profile.update({
        where: { id: people.host.profile },
        data: { privacyLevel: 'PUBLIC' },
      });
    }
  });

  it('tells the host once however many staff take a live down at the same moment', async () => {
    const live = await recorded();
    const use = new RemoveLiveUseCase(
      prisma,
      {} as never,
      {} as never,
      { execute: vi.fn() } as never,
      {
        create: async (notice: {
          recipientId: string;
          targetType: string;
          targetId: string;
        }) => {
          // Time enough for the other to look for it before it is written.
          await new Promise((resolve) => setTimeout(resolve, 200));
          await prisma.notification.create({
            data: {
              recipientId: notice.recipientId,
              targetType: notice.targetType,
              targetId: notice.targetId,
              type: 'MODERATION',
              content: 'Removed',
            },
          });
        },
      } as never,
    );
    await Promise.all([1, 2].map(() => use.execute('admin', live.id)));
    expect(
      await prisma.notification.count({ where: { targetId: live.id } }),
    ).toBe(1);
  });

  it('makes no post of one staff took down', async () => {
    const live = await recorded({ endedByStaff: true });
    await expect(
      recordings.publish(people.host.profile, live.id),
    ).rejects.toMatchObject({ status: 404 });
    expect(
      await prisma.postMedia.count({
        where: { url: `/uploads/${live.name}.mp4` },
      }),
    ).toBe(0);
  });
});
