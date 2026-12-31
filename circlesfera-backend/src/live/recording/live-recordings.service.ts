import * as fs from 'node:fs';
import * as path from 'node:path';
import { ErrorCode } from '@circlesfera/shared';
import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { type LiveRecordingStatus, Visibility } from '@prisma/client';
import {
  APPEAL_WINDOW_MONTHS,
  appealDeadline,
} from '../../appeals/appeal-window.js';
import { AppException } from '../../common/errors/app.exception.js';
import { PostPublishingService } from '../../posts/post-publishing.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { UploadsService } from '../../uploads/uploads.service.js';
import {
  RECORDING_KEPT_DAYS,
  REPLAY_BEING_MADE_FILE,
  recordingsFolder,
} from './live-recording.constants.js';

const DAY_MS = 24 * 60 * 60 * 1000;
// A recorder's file still there after this long is deleted by the nightly
// clean-up. One whose broadcast is still being recorded, or waits for its
// replay, is kept as long as a recording is.
const RAW_KEPT_MS = 48 * 60 * 60 * 1000;
// A file of the host of a broadcast or of one of its guests: a picture, a
// sound, or both in one.
const RAW_FILE =
  /^live-[0-9a-f-]{36}-(?:host|cohost-\d+|guest-[0-9a-f-]{36}(?:-\d+)?)(?:-TR_[0-9a-z]+-\d+)?\.(?:webm|mp4|ogg)$/i;
// Where the broadcast's id is in that name.
const RAW_ID_AT = 'live-'.length;
const RAW_ID_LENGTH = 36;
// The recorder's own description of one of its jobs, named by the job's id.
const JOB_FILE = /^(EG_[0-9A-Za-z]{12})\.json$/;
// The folder of a replay: the name of the video it stands for.
const REPLAY_FOLDER = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ERASE_PAGE = 100;

// A replay's stream folder, and the name of the video it is recorded under.
const REPLAY_PLAYLIST = /^\/uploads\/([0-9a-f-]{36})\/master\.m3u8$/i;

/** The stored file a replay is recorded under, or null for another address. */
export function replayFileKey(replayUrl: string | null): string | null {
  const match = replayUrl ? REPLAY_PLAYLIST.exec(replayUrl) : null;
  return match ? `/uploads/${match[1]}.mp4` : null;
}

const RECORDING_SELECT = {
  id: true,
  audience: true,
  title: true,
  startedAt: true,
  endedAt: true,
  recordingStatus: true,
  recordingDurationMs: true,
  replayUrl: true,
  thumbnailUrl: true,
  publishedAt: true,
  postId: true,
} as const;

interface RecordingRow {
  id: string;
  title: string | null;
  startedAt: Date;
  endedAt: Date | null;
  recordingStatus: LiveRecordingStatus;
  recordingDurationMs: number | null;
  replayUrl: string | null;
  thumbnailUrl: string | null;
  publishedAt: Date | null;
  postId: string | null;
}

/**
 * What the host does with the recordings of their broadcasts: share one,
 * which makes it a post, or delete it; and the archive of those they did
 * neither with, kept 30 days after the broadcast.
 */
@Injectable()
export class LiveRecordingsService {
  private readonly logger = new Logger(LiveRecordingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly uploads: UploadsService,
    private readonly posts: PostPublishingService,
  ) {}

  // The days left before a recording not published is deleted.
  private daysLeft(endedAt: Date | null, now: Date): number | null {
    if (!endedAt) return null;
    const left =
      endedAt.getTime() + RECORDING_KEPT_DAYS * DAY_MS - now.getTime();
    return Math.max(0, Math.ceil(left / DAY_MS));
  }

  private view(row: RecordingRow, now: Date) {
    return {
      ...row,
      daysLeft: row.publishedAt ? null : this.daysLeft(row.endedAt, now),
    };
  }

  /**
   * Where the recording of one of the host's broadcasts is, for the summary
   * shown when it ends. A broadcast ended by staff shows none: its
   * recording is kept for their review, never offered to the host.
   */
  async getOwn(hostId: string, streamId: string, now: Date = new Date()) {
    const row = await this.prisma.liveStream.findFirst({
      where: { id: streamId, hostId },
      select: { ...RECORDING_SELECT, endedByStaff: true },
    });
    if (!row) {
      throw AppException.NotFound(
        ErrorCode.STREAM_NOT_FOUND,
        'Stream not found',
      );
    }
    const { endedByStaff, ...recording } = row;
    if (endedByStaff) {
      return {
        ...recording,
        recordingStatus: 'NONE' as const,
        recordingDurationMs: null,
        replayUrl: null,
        thumbnailUrl: null,
        publishedAt: null,
        postId: null,
        daysLeft: null,
      };
    }
    return this.view(recording, now);
  }

  /**
   * The host's archive: the recordings of their broadcasts not published,
   * being made or ready, newest first, with the days left before each is
   * deleted.
   */
  async listArchive(hostId: string, now: Date = new Date()) {
    const rows = await this.prisma.liveStream.findMany({
      where: {
        hostId,
        status: 'ENDED',
        endedByStaff: false,
        publishedAt: null,
        recordingStatus: { in: ['PROCESSING', 'READY'] },
        endedAt: {
          gte: new Date(now.getTime() - RECORDING_KEPT_DAYS * DAY_MS),
        },
      },
      select: RECORDING_SELECT,
      orderBy: [{ endedAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
    return rows.map((row) => this.view(row, now));
  }

  // The host's own recording, ended and ready, not of a broadcast ended by
  // staff. Any other is answered as missing or not ready.
  private async ownReady(hostId: string, streamId: string) {
    const row = await this.prisma.liveStream.findFirst({
      where: { id: streamId, hostId, endedByStaff: false },
      select: {
        title: true,
        audience: true,
        status: true,
        endedAt: true,
        recordingStatus: true,
        replayUrl: true,
        thumbnailUrl: true,
      },
    });
    if (!row) {
      throw AppException.NotFound(
        ErrorCode.STREAM_NOT_FOUND,
        'Stream not found',
      );
    }
    if (row.status !== 'ENDED' || row.recordingStatus !== 'READY') {
      throw this.notReady();
    }
    return row;
  }

  /**
   * Shares the recording: from then on it is a post of the host, a Frame with
   * their words, and the archive has it no more. Asked twice, there is one
   * post. A broadcast for some people only is not shared: a post has no way
   * to be for them alone.
   */
  async publish(hostId: string, streamId: string, caption?: string) {
    const shared = await this.prisma.liveStream.findFirst({
      where: { id: streamId, hostId, publishedAt: { not: null } },
      select: { publishedAt: true, postId: true },
    });
    if (shared) return shared;
    const row = await this.ownReady(hostId, streamId);
    const video = replayFileKey(row.replayUrl);
    if (!video || !row.replayUrl || row.audience !== 'EVERYONE') {
      throw this.notReady();
    }
    const publishedAt = new Date();
    const post = await this.posts.create(
      hostId,
      {
        type: 'FRAME',
        caption: caption ?? row.title ?? undefined,
        visibility: Visibility.PUBLIC,
        media: [{ url: video, type: 'video' }],
      },
      {
        stream: {
          standardUrl: row.replayUrl,
          ...(row.thumbnailUrl ? { thumbnailUrl: row.thumbnailUrl } : {}),
        },
        // Only of a recording still the host's to share: not one deleted,
        // taken down by staff or shared by another request meanwhile.
        handOver: async (tx, postId) => {
          const { count } = await tx.liveStream.updateMany({
            where: {
              id: streamId,
              hostId,
              endedByStaff: false,
              recordingStatus: 'READY',
              publishedAt: null,
              replayUrl: row.replayUrl,
            },
            data: {
              publishedAt,
              postId,
              recordingStatus: 'NONE',
              replayUrl: null,
              thumbnailUrl: null,
            },
          });
          if (count === 0) throw this.notReady();
        },
      },
    );
    return { publishedAt, postId: post.id };
  }

  private notReady() {
    return AppException.Conflict(
      ErrorCode.RECORDING_NOT_READY,
      'The recording is not ready',
    );
  }

  /**
   * Deletes a recording not shared. Its files are kept, readable by the host
   * only, until 30 days from the end of the broadcast, no longer than if it
   * had not been deleted.
   */
  async remove(hostId: string, streamId: string) {
    const row = await this.ownReady(hostId, streamId);
    // The recording and its files are settled together: if the files
    // cannot be set aside, the recording stays and can be deleted again.
    await this.prisma.$transaction(
      async (tx) => {
        const changed = await tx.liveStream.updateMany({
          // Not one shared or taken down by staff meanwhile.
          where: {
            id: streamId,
            hostId,
            endedByStaff: false,
            recordingStatus: 'READY',
            publishedAt: null,
          },
          data: {
            recordingStatus: 'NONE',
            replayUrl: null,
            thumbnailUrl: null,
          },
        });
        // Not deleted: its host is told, and finds where it is now.
        if (changed.count === 0) throw this.notReady();
        await this.uploads.releaseContentFiles(
          [replayFileKey(row.replayUrl)],
          tx,
          row.endedAt ?? undefined,
        );
      },
      { timeout: 30_000, maxWait: 5_000 },
    );
    return { success: true };
  }

  /**
   * Every night: deletes at once the recordings not published within 30
   * days of their broadcast (they were kept those days already), those of
   * broadcasts ended by staff once their review window (the appeal window)
   * is over, the recorder's files left more than 48 hours, and what the
   * recorder wrote of its jobs that are over. Safe on two servers: each
   * recording is taken from the state it was read in. Never throws.
   */
  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async eraseExpired(now: Date = new Date()): Promise<number> {
    let erased = 0;
    try {
      erased += await this.eraseReady(
        false,
        new Date(now.getTime() - RECORDING_KEPT_DAYS * DAY_MS),
        () => true,
      );
      const reviewed = new Date(now);
      reviewed.setUTCMonth(reviewed.getUTCMonth() - APPEAL_WINDOW_MONTHS);
      erased += await this.eraseReady(
        true,
        reviewed,
        (since) => appealDeadline(since) <= now,
      );
      await this.eraseOldRecorderFiles(now);
      await this.eraseJobFiles();
      await this.eraseHalfMadeReplays();
      // Who sent what in a recording serves to make its replay, and no more.
      await this.prisma.liveRecordingPart.deleteMany({
        where: {
          status: { not: 'RECORDING' },
          endedAt: { lt: new Date(now.getTime() - RAW_KEPT_MS) },
          stream: { recordingStatus: { notIn: ['RECORDING', 'PROCESSING'] } },
        },
      });
    } catch (error: unknown) {
      this.logger.error(
        `Deleting expired recordings stopped: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.logger.log(`Deleted ${erased} expired recordings.`);
    return erased;
  }

  // Deletes, a page at a time, the ready recordings not published of
  // broadcasts that ended before the cutoff (by staff, or not) and whose
  // time is over. Answers how many.
  private async eraseReady(
    endedByStaff: boolean,
    cutoff: Date,
    over: (since: Date) => boolean,
  ): Promise<number> {
    let erased = 0;
    let after: string | undefined;
    for (;;) {
      const page = await this.prisma.liveStream.findMany({
        where: {
          recordingStatus: 'READY',
          publishedAt: null,
          endedByStaff,
          endedAt: { lt: cutoff },
          ...(after ? { id: { gt: after } } : {}),
        },
        select: {
          id: true,
          hostId: true,
          replayUrl: true,
          endedAt: true,
          takenDownAt: true,
        },
        orderBy: { id: 'asc' },
        take: ERASE_PAGE,
      });
      if (page.length === 0) break;
      after = page[page.length - 1].id;
      for (const row of page) {
        // Taken down after the broadcast, it is reviewed from then.
        const since = row.takenDownAt ?? row.endedAt;
        if (!since || !over(since)) continue;
        try {
          // The row is held while its files go, so a publish at that moment
          // waits and then finds it gone. Files first: if one cannot be
          // deleted, the row is kept and tried again tomorrow, and no file
          // is ever left named by no row.
          const done = await this.prisma.$transaction(
            async (tx) => {
              const [held] = await tx.$queryRaw<
                {
                  recordingStatus: string;
                  publishedAt: Date | null;
                  endedByStaff: boolean;
                }[]
              >`SELECT "recordingStatus", "publishedAt", "endedByStaff" FROM "live_streams" WHERE id = ${row.id} FOR UPDATE`;
              if (
                held?.recordingStatus !== 'READY' ||
                held.publishedAt !== null ||
                held.endedByStaff !== endedByStaff
              ) {
                return false;
              }
              await this.uploads.deleteFilesOfErasedContent(
                row.hostId,
                [replayFileKey(row.replayUrl)],
                { liveStream: [row.id] },
              );
              await tx.liveStream.update({
                where: { id: row.id },
                data: {
                  recordingStatus: 'NONE',
                  replayUrl: null,
                  thumbnailUrl: null,
                },
              });
              return true;
            },
            { timeout: 60_000, maxWait: 5_000 },
          );
          if (done) erased++;
        } catch (error: unknown) {
          this.logger.warn(
            `The recording of broadcast ${row.id} could not be deleted; it is tried again tomorrow: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    return erased;
  }

  // The recorder's files older than 48 hours, except those still needed: by a
  // broadcast that goes on, or by a replay not made yet. One
  // waiting for its replay longer than a recording is kept goes too, and the
  // replay is marked failed.
  private async eraseOldRecorderFiles(now: Date): Promise<void> {
    const folder = recordingsFolder();
    const names = await fs.promises.readdir(folder).catch(() => []);
    for (const name of names) {
      if (!RAW_FILE.test(name)) continue;
      const file = path.join(folder, name);
      const stat = await fs.promises.stat(file).catch(() => null);
      const age = stat ? now.getTime() - stat.mtimeMs : 0;
      if (age < RAW_KEPT_MS) continue;
      // The rows first, then the file: both can be repeated, and one file
      // that fails does not stop the others.
      try {
        const stream = await this.prisma.liveStream.findUnique({
          where: { id: name.slice(RAW_ID_AT, RAW_ID_AT + RAW_ID_LENGTH) },
          select: { recordingStatus: true },
        });
        if (
          stream?.recordingStatus === 'RECORDING' ||
          (stream?.recordingStatus === 'PROCESSING' &&
            age < RECORDING_KEPT_DAYS * DAY_MS)
        ) {
          continue;
        }
        await this.prisma.liveStream.updateMany({
          where: { recordingFile: name, recordingStatus: 'PROCESSING' },
          data: { recordingStatus: 'FAILED' },
        });
        await this.prisma.liveStream.updateMany({
          where: { recordingFile: name },
          data: { recordingFile: null },
        });
        await fs.promises.rm(file, { force: true });
      } catch (error: unknown) {
        this.logger.warn(
          `The recorder file ${name} could not be cleared; it is tried again tomorrow: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  // The folders of replays a server that stopped left half made: each says
  // whose it was, and goes unless that broadcast still waits for its replay.
  // One saved after all only loses what marked it.
  private async eraseHalfMadeReplays(): Promise<void> {
    const uploads = path.join(process.cwd(), 'uploads');
    const names = await fs.promises.readdir(uploads).catch(() => []);
    for (const name of names) {
      if (!REPLAY_FOLDER.test(name)) continue;
      const folder = path.join(uploads, name);
      const mark = path.join(folder, REPLAY_BEING_MADE_FILE);
      const streamId = await fs.promises
        .readFile(mark, 'utf8')
        .catch(() => null);
      if (streamId === null) continue;
      try {
        const stream = await this.prisma.liveStream.findUnique({
          where: { id: streamId },
          select: { recordingStatus: true },
        });
        if (stream?.recordingStatus === 'PROCESSING') continue;
        // Recorded with the replay itself, and until its files are deleted:
        // one the host deleted since is still kept its days.
        const saved = await this.prisma.storedFile.findUnique({
          where: { key: `/uploads/${name}.mp4` },
          select: { key: true },
        });
        for (const left of saved ? [mark] : [`${folder}.mp4`, folder]) {
          await fs.promises.rm(left, { recursive: true, force: true });
        }
      } catch (error: unknown) {
        this.logger.warn(
          `The half-made replay ${name} could not be cleared; it is tried again tomorrow: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  // The descriptions of jobs the recorder left beside its recordings, which
  // nothing reads: each is deleted unless its job is still being recorded.
  private async eraseJobFiles(): Promise<void> {
    const folder = recordingsFolder();
    const names = await fs.promises.readdir(folder).catch(() => []);
    const left = names.filter((name) => JOB_FILE.test(name));
    if (left.length === 0) return;
    const running = await this.prisma.liveRecordingPart.findMany({
      where: { status: 'RECORDING', egressId: { not: null } },
      select: { egressId: true },
    });
    const kept = new Set(running.map((part) => `${part.egressId}.json`));
    for (const name of left) {
      if (kept.has(name)) continue;
      await fs.promises
        .rm(path.join(folder, name), { force: true })
        .catch((error: unknown) =>
          this.logger.warn(
            `The recorder file ${name} could not be deleted; it is tried again tomorrow: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    }
  }
}
