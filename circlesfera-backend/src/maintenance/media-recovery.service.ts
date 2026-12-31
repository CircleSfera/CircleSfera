import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { UploadsService } from '../uploads/uploads.service.js';

// How many videos without their stream one run takes at most.
const STREAMLESS_VIDEOS_PER_RUN = 50;

// How long a video without its stream is left alone, since it was published
// or last looked at.
const STREAMLESS_VIDEO_WAIT_MS = 60 * 60 * 1000;

// Videos left without their stream, and stories without their painted layer, get
// their job asked for again.
@Injectable()
export class MediaRecoveryService {
  private readonly logger = new Logger(MediaRecoveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly uploadsService: UploadsService,
  ) {}

  // Video stories whose painted layer is still waiting, ten minutes after
  // they were made, get their join another chance if it was lost, and those
  // whose stream was never asked for get it asked for.
  @Cron(CronExpression.EVERY_5_MINUTES)
  async recoverStoryOverlays() {
    try {
      const now = Date.now();
      const waiting = await this.prisma.story.findMany({
        where: {
          overlayUrl: { not: null },
          createdAt: { lt: new Date(now - 10 * 60 * 1000) },
          expiresAt: { gt: new Date(now) },
        },
        select: { id: true },
        take: 100,
      });
      for (const story of waiting) {
        const outcome = await this.uploadsService.recoverStoryOverlay(story.id);
        if (outcome !== 'left') {
          this.logger.log(`Join of story ${story.id} ${outcome} again`);
        }
      }
      // A video whose stream was never asked for, as when a join was written
      // but its stream could not be queued.
      const streamless = await this.prisma.story.findMany({
        where: {
          mediaType: 'video',
          overlayUrl: null,
          standardUrl: null,
          createdAt: { lt: new Date(now - 10 * 60 * 1000) },
          expiresAt: { gt: new Date(now) },
        },
        select: { id: true, url: true },
        take: 100,
      });
      for (const story of streamless) {
        if (await this.uploadsService.recoverTranscode(story.url)) {
          this.logger.log(`Stream of story ${story.id} asked for again`);
        }
      }
    } catch (error) {
      this.logger.error('Error while recovering story joins:', error);
    }
  }

  // Videos of posts, comments, messages and stories published without their
  // stream, as when it was made before they were published or its job was
  // lost or failed at its upload, get it asked for again. They are read from
  // their Media, whose few rows still PENDING or FAILED are found by an
  // index whatever the size of the tables of content. An old one never
  // delays a new upload: a run adds nothing while any video waits in the
  // queue, and what it adds goes after them.
  //
  // Each row taken is written with the time, in one statement, so that two
  // servers never take the same one and the rows not looked at for longest
  // come first. None that cannot be made comes back for ever: a video whose
  // job of this kind failed all its tries, or that is no longer stored, is
  // marked FAILED with the reason and not taken again. One of a person who is
  // banned or suspended waits, looked at now and then, until they are not.
  @Cron(CronExpression.EVERY_5_MINUTES)
  async recoverVideoStreams() {
    try {
      if (!(await this.uploadsService.isVideoQueueClear())) return;

      const now = Date.now();
      const waiting = {
        kind: 'VIDEO',
        standardUrl: null,
        OR: [
          { status: 'PENDING' },
          // Taken for failed for being old when its Media row was made, with
          // nobody having tried: a real failure always says why.
          { status: 'FAILED', failureReason: null },
        ],
        // A video published lately, whose stream may still be on its way, or
        // one looked at lately, is left for later.
        updatedAt: { lt: new Date(now - STREAMLESS_VIDEO_WAIT_MS) },
      } satisfies Prisma.MediaWhereInput;
      const oldest = await this.prisma.media.findMany({
        where: waiting,
        orderBy: { updatedAt: 'asc' },
        select: { id: true },
        take: STREAMLESS_VIDEOS_PER_RUN,
      });
      if (oldest.length === 0) return;
      const taken = await this.prisma.media.updateManyAndReturn({
        where: { id: { in: oldest.map((media) => media.id) }, ...waiting },
        data: { status: 'PENDING', failedAt: null, updatedAt: new Date(now) },
        select: { id: true, url: true },
      });

      // The storage's record names every file it keeps: a video not in it is
      // gone, or was never this storage's.
      const stored = await this.prisma.storedFile.findMany({
        where: { key: { in: taken.map((media) => media.url) } },
        select: { key: true, detachedAt: true },
      });
      const detachedAt = new Map(stored.map((f) => [f.key, f.detachedAt]));

      let asked = 0;
      for (const media of taken) {
        if (!detachedAt.has(media.url)) {
          await this.giveUpOnStream(media.id, 'The video is not stored');
          continue;
        }
        // The file of deleted content: made only if the content is restored.
        if (detachedAt.get(media.url)) continue;
        const added = await this.uploadsService.recoverTranscode(media.url);
        if (added) {
          asked++;
          continue;
        }
        // A job is kept: on its way, done a moment ago, or one of this kind
        // that failed when there was no row yet to say so.
        const failure = await this.uploadsService.transcodeFailure(media.url);
        if (failure) await this.giveUpOnStream(media.id, failure);
      }
      if (asked > 0) {
        this.logger.log(`Stream of ${asked} published videos asked for again`);
      }
    } catch (error) {
      this.logger.error('Error while recovering streams of videos:', error);
    }
  }

  // Only a row still waiting: one that got its stream meanwhile keeps it.
  private async giveUpOnStream(mediaId: string, reason: string) {
    await this.prisma.media.updateMany({
      where: { id: mediaId, status: 'PENDING' },
      data: {
        status: 'FAILED',
        failedAt: new Date(),
        failureReason: reason.slice(0, 500),
      },
    });
  }
}
