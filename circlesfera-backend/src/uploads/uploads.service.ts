import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import {
  FRAME_LOOK_RANGES,
  type FrameLook,
  type FrameLookKey,
} from '@circlesfera/shared';
import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import type { Job, Queue } from 'bullmq';
import {
  assertMediaDurationInRange,
  FRAME_CLIPS_MAX,
} from '../common/constants/media-duration.constants.js';
import { queueJobId } from '../common/utils/queue-job-id.util.js';
import { OutboxService } from '../outbox/outbox.service.js';
import {
  STORAGE_PROVIDER,
  type StorageProvider,
} from './interfaces/storage-provider.interface.js';
import type { UploadedFile } from './interfaces/uploaded-file.interface.js';
import { MediaProcessorService } from './media-processor.service.js';
import { MediaSignatureValidator } from './media-signature.validator.js';
import type { IgnoredRows } from './services/media-references.service.js';
import { StoredFilesService } from './services/stored-files.service.js';
import { VOICE_NOTE_MIME, VoiceNoteConverter } from './voice-note.converter.js';

export const DEFAULT_MAX_VIDEO_QUEUE_BACKLOG = 20;
export const DEFAULT_MAX_USER_CONCURRENT_VIDEO_JOBS = 2;

export interface TranscodeJobData {
  url: string;
  originalname?: string;
  userId?: string;
  // The stream was asked for before and has no job left on its way: only
  // when this one fails all its tries is the video given up.
  recovery?: boolean;
}

/** One recorded clip of a Frame and the part of it that is kept, in ms. */
export interface FrameClip {
  url: string;
  startMs: number;
  endMs: number;
}

/** What the server puts a Frame together from. */
export interface FrameAssemblyJobData {
  profileId: string;
  // Counted in the person's share of the video queue.
  userId?: string;
  clips: FrameClip[];
  layerUrl?: string;
  muted?: boolean;
  look?: FrameLook;
}

/**
 * Only the known values of a look, each a whole number within its range; a
 * look that leaves the picture as it is is none. Anything else is refused.
 */
export function frameLookFrom(look: unknown): FrameLook | undefined {
  if (look === undefined || look === null) return undefined;
  if (typeof look !== 'object') {
    throw new BadRequestException('FRAME_LOOK_INVALID');
  }
  const kept: FrameLook = {};
  for (const [key, value] of Object.entries(look)) {
    if (value === undefined) continue;
    if (!Object.hasOwn(FRAME_LOOK_RANGES, key)) {
      throw new BadRequestException('FRAME_LOOK_INVALID');
    }
    const range = FRAME_LOOK_RANGES[key as FrameLookKey];
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < range.min ||
      value > range.max
    ) {
      throw new BadRequestException('FRAME_LOOK_INVALID');
    }
    if (value !== range.neutral) kept[key as FrameLookKey] = value;
  }
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** Where a Frame being put together is: its video once it is ready. */
export interface FrameAssemblyStatus {
  status: 'PENDING' | 'READY' | 'FAILED';
  url?: string;
}

/** The name of the job that puts a Frame together. */
export const FRAME_ASSEMBLY_JOB = 'frame-assembly';

// Service for file upload and deletion. Delegates to a pluggable StorageProvider.
/** Retries and how long a video job is kept, done or failed. */
const VIDEO_JOB_RETRIES = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { count: 100, age: 24 * 3600 },
  removeOnFail: { count: 100, age: 7 * 24 * 3600 },
} as const;

/**
 * Retries and how long a Frame being put together is kept. One retry: a
 * Frame can take minutes of the video queue. Kept by age only, so a busy
 * queue does not drop a finished one before its author asks after it.
 */
const FRAME_ASSEMBLY_JOB_OPTIONS = {
  attempts: 2,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { age: 24 * 3600 },
  removeOnFail: { age: 7 * 24 * 3600 },
} as const;

/**
 * How the stream of a video left without one is asked for again. Its tries
 * are spread over more than an hour (5, 10, 20 and 40 minutes apart), so that
 * a storage, a disk or a database that fails for a while is not taken for a
 * video that cannot be made. Kept by age only, so that these jobs push none
 * of a new upload out of those kept by number.
 */
const RECOVERY_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 5 * 60 * 1000 },
  removeOnComplete: { age: 24 * 3600 },
  removeOnFail: { age: 7 * 24 * 3600 },
} as const;

/** The id of the job that makes the stream of a video: one per file. */
function transcodeJobId(url: string): string {
  return queueJobId('transcode', path.basename(url, path.extname(url)));
}

/** Any priority goes after the jobs with none, those of new uploads. */
const AFTER_NEW_UPLOADS_PRIORITY = 10;

@Injectable()
export class UploadsService {
  private readonly logger = new Logger(UploadsService.name);

  constructor(
    @Inject(STORAGE_PROVIDER)
    private readonly storageProvider: StorageProvider,
    @Inject(MediaProcessorService)
    private readonly mediaProcessor: MediaProcessorService,
    private readonly signatureValidator: MediaSignatureValidator,
    private readonly voiceNoteConverter: VoiceNoteConverter,
    private readonly storedFiles: StoredFilesService,
    @InjectQueue('video-transcoding') private readonly videoQueue: Queue,
    @Optional() private readonly configService?: ConfigService,
    @Optional()
    @InjectQueue('media-cleanup')
    private readonly mediaCleanupQueue?: Queue,
    @Optional()
    @Inject(OutboxService)
    private readonly outboxService?: OutboxService,
  ) {}

  /**
   * Admission control and account quota verification for video processing.
   * Rejects requests if:
   * 1. Global backlog of waiting + active transcoding jobs reaches saturation limit.
   * 2. Per-user quota of waiting, active or retrying (delayed) jobs is exceeded.
   */
  private async assertVideoAdmission(userId?: string): Promise<void> {
    const maxBacklog =
      this.configService?.get<number>('VIDEO_TRANSCODING_MAX_BACKLOG') ??
      DEFAULT_MAX_VIDEO_QUEUE_BACKLOG;
    const maxUserQuota =
      this.configService?.get<number>('VIDEO_TRANSCODING_USER_QUOTA') ??
      DEFAULT_MAX_USER_CONCURRENT_VIDEO_JOBS;

    const [waitingCount, activeCount] = await Promise.all([
      this.videoQueue.getWaitingCount(),
      this.videoQueue.getActiveCount(),
    ]);

    if (waitingCount + activeCount >= maxBacklog) {
      this.logger.warn(
        `Video admission denied: queue backlog saturated (waiting: ${waitingCount}, active: ${activeCount}, max: ${maxBacklog})`,
      );
      throw new ServiceUnavailableException(
        'Video processing capacity is currently saturated. Please try again later.',
      );
    }

    if (userId && typeof this.videoQueue.getJobs === 'function') {
      const activeAndWaitingJobs = await this.videoQueue.getJobs([
        'active',
        'waiting',
        'delayed',
      ]);
      // A stream the server asks for again is not one the person asked for.
      const userJobCount = activeAndWaitingJobs.filter((job) => {
        const data = job.data as TranscodeJobData | undefined;
        return data?.userId === userId && !data.recovery;
      }).length;

      if (userJobCount >= maxUserQuota) {
        this.logger.warn(
          `Video admission denied: user quota exceeded for ${userId} (active/waiting: ${userJobCount}, max: ${maxUserQuota})`,
        );
        throw new HttpException(
          'You have reached the maximum number of concurrent video processing jobs. Please wait for previous videos to finish processing.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
  }

  // Upload a file to the configured storage provider.
  // Processes images into multiple optimized variants (original, standard, thumbnail).
  // Param file: The uploaded file data
  // Param userId: The ID of the user requesting the upload (used for video quota enforcement)
  // Param profileId: The Profile the person acts as; the stored files belong to it
  // Returns The public URLs and MIME type of the stored file
  /**
   * Stores a file a person sent. A clip of a Frame (`frameClip`) must be a
   * video and is stored as it is: it is only put together with the others,
   * so no stream is made of it and it takes no place in the video queue.
   */
  async uploadFile(
    received: UploadedFile,
    userId?: string,
    profileId?: string,
    options: { frameClip?: boolean } = {},
  ): Promise<{
    url: string;
    standardUrl?: string;
    thumbnailUrl?: string;
    type: string;
  }> {
    this.logger.log(
      `Received upload request for: ${received.originalname} (${received.mimetype}) user: ${userId ?? 'anonymous'}`,
    );
    let file = received;

    try {
      // Validate file signature before any processing or storage.
      await this.signatureValidator.validate(file.buffer, file.mimetype);

      // A recorded voice note is stored as sound only, in one format.
      if (this.voiceNoteConverter.isRecordedVoice(file.mimetype)) {
        file = {
          ...file,
          buffer: await this.voiceNoteConverter.toM4a(file.buffer),
          mimetype: VOICE_NOTE_MIME,
        };
      }

      const isVideo = file.mimetype.startsWith('video/');
      if (options.frameClip && !isVideo) {
        throw new BadRequestException('FRAME_CLIP_NOT_VIDEO');
      }
      // Perform video admission control before processing or uploading bytes to storage
      if (isVideo && !options.frameClip) {
        await this.assertVideoAdmission(userId);
      }

      const processed = await this.mediaProcessor.process(file);
      const isImage = file.mimetype.startsWith('image/');

      if (isImage) {
        this.logger.debug(`Uploading 3 image variants...`);
        const [orig, std, thumb] = await Promise.all([
          this.storageProvider.upload({
            ...file,
            buffer: processed.original.buffer,
            mimetype: processed.original.mimetype,
          }),
          this.storageProvider.upload({
            ...file,
            buffer: processed.standard.buffer,
            mimetype: processed.standard.mimetype,
          }),
          this.storageProvider.upload({
            ...file,
            buffer: processed.thumbnail.buffer,
            mimetype: processed.thumbnail.mimetype,
          }),
        ]);
        await this.recordOrDiscard([orig.url, std.url, thumb.url], {
          profileId,
          userId,
        });

        return {
          url: orig.url,
          standardUrl: std.url,
          thumbnailUrl: thumb.url,
          type: orig.type,
        };
      }

      // Non-images (Video/Audio/Docs)
      this.logger.debug(`File processed, handing off to storage provider...`);
      const result = await this.storageProvider.upload({
        ...file,
        buffer: processed.original.buffer,
        mimetype: processed.original.mimetype,
      });
      await this.recordOrDiscard([result.url], { profileId, userId });

      if (isVideo && !options.frameClip) {
        await this.enqueueTranscode(result.url, {
          originalname: file.originalname,
          userId,
        });
      }

      return result;
    } catch (error: unknown) {
      this.logger.error(
        `Upload flow failed for ${file.originalname}: ${error instanceof Error ? error.stack : String(error)}`,
      );
      throw error;
    }
  }

  // Records the files just stored as the Profile's. A file that cannot be
  // recorded is deleted again: with no owner it could be neither attached
  // nor deleted by its Profile. A session with no Profile records none.
  private async recordOrDiscard(
    keys: string[],
    by: { profileId?: string; userId?: string },
  ): Promise<void> {
    try {
      await this.storedFiles.record(keys, {
        profileId: by.profileId || null,
        uploadedById: by.userId || null,
      });
    } catch (error) {
      await Promise.all(
        keys.map((key) => this.storageProvider.delete(key).catch(() => {})),
      );
      throw error;
    }
  }

  /** Makes the stream and the cover of a stored video, once per file. */
  async enqueueTranscode(
    url: string,
    from: { originalname?: string; userId?: string } = {},
  ): Promise<void> {
    const deterministicJobId = transcodeJobId(url);
    this.logger.log(
      `Enqueuing video for HLS transcoding: ${url} (user: ${from.userId ?? 'anonymous'}, jobId: ${deterministicJobId})`,
    );
    await this.videoQueue.add(
      'transcode',
      { url, originalname: from.originalname, userId: from.userId },
      {
        jobId: deterministicJobId,
        ...VIDEO_JOB_RETRIES,
      },
    );
  }

  /** Joins the painted layer of a video story to its video, once per story. */
  async enqueueStoryOverlay(storyId: string): Promise<void> {
    await this.videoQueue.add(
      'story-overlay',
      { storyId },
      { jobId: queueJobId('story-overlay', storyId), ...VIDEO_JOB_RETRIES },
    );
  }

  /**
   * Asks for a Frame to be put together from its clips, in their order, with
   * the painted layer over them. Every file must be of this storage and the
   * Profile's own, each clip's part must start before it ends, and the parts
   * together must last as long as a Frame may. Answers the id to ask after.
   */
  async startFrameAssembly(
    by: { profileId: string; userId?: string },
    request: {
      clips: FrameClip[];
      layerUrl?: string;
      muted?: boolean;
      look?: FrameLook;
    },
  ): Promise<{ id: string }> {
    const { clips, layerUrl, muted } = request;
    const look = frameLookFrom(request.look);
    if (clips.length === 0 || clips.length > FRAME_CLIPS_MAX) {
      throw new BadRequestException('FRAME_CLIPS_OUT_OF_RANGE');
    }
    for (const clip of clips) {
      if (
        !Number.isInteger(clip.startMs) ||
        !Number.isInteger(clip.endMs) ||
        clip.startMs < 0 ||
        clip.endMs <= clip.startMs
      ) {
        throw new BadRequestException('FRAME_CLIP_RANGE_INVALID');
      }
    }
    const files = [
      ...clips.map((clip) => clip.url),
      ...(layerUrl ? [layerUrl] : []),
    ];
    if (!files.every((url) => this.ownsUrl(url))) {
      throw new BadRequestException('FRAME_MEDIA_NOT_OURS');
    }
    const lengthMs = clips.reduce(
      (sum, clip) => sum + clip.endMs - clip.startMs,
      0,
    );
    const window = assertMediaDurationInRange('FRAME', lengthMs / 1000);
    if (!window.ok) {
      throw new BadRequestException(window.code);
    }
    // Only the Profile's own stored files can be put together.
    await this.storedFiles.assertOwnedBy(by.profileId, files);
    await this.assertVideoAdmission(by.userId);

    const id = randomUUID();
    const data: FrameAssemblyJobData = {
      profileId: by.profileId,
      userId: by.userId,
      clips: clips.map(({ url, startMs, endMs }) => ({ url, startMs, endMs })),
      layerUrl,
      muted,
      ...(look ? { look } : {}),
    };
    await this.videoQueue.add(FRAME_ASSEMBLY_JOB, data, {
      jobId: queueJobId(FRAME_ASSEMBLY_JOB, id),
      ...FRAME_ASSEMBLY_JOB_OPTIONS,
    });
    return { id };
  }

  /**
   * Where a Frame the Profile asked for is. A job that is not there, or that
   * another Profile asked for, is answered as not found alike.
   */
  async frameAssemblyStatus(
    profileId: string,
    id: string,
  ): Promise<FrameAssemblyStatus> {
    const job = await this.videoQueue.getJob(
      queueJobId(FRAME_ASSEMBLY_JOB, id),
    );
    if (
      !job ||
      job.name !== FRAME_ASSEMBLY_JOB ||
      (job.data as FrameAssemblyJobData | undefined)?.profileId !== profileId
    ) {
      throw new NotFoundException('FRAME_ASSEMBLY_NOT_FOUND');
    }
    const state = await job.getState();
    if (state === 'failed') return { status: 'FAILED' };
    if (state !== 'completed') return { status: 'PENDING' };
    const url = (job.returnvalue as { url?: unknown } | undefined)?.url;
    return typeof url === 'string'
      ? { status: 'READY', url }
      : { status: 'FAILED' };
  }

  /** Makes the replay of a recorded broadcast, once per broadcast. */
  async enqueueLiveReplay(streamId: string): Promise<void> {
    await this.videoQueue.add(
      'live-replay',
      { streamId },
      { jobId: queueJobId('live-replay', streamId), ...VIDEO_JOB_RETRIES },
    );
  }

  /**
   * Asks again for the replay of a recording waiting for one when no job
   * for it is kept. A job kept, done or failed, is left as it is.
   */
  async recoverLiveReplay(streamId: string): Promise<boolean> {
    if (await this.videoQueue.getJob(queueJobId('live-replay', streamId))) {
      return false;
    }
    await this.enqueueLiveReplay(streamId);
    return true;
  }

  /**
   * Gives a story's join another chance when it was lost: its job is gone,
   * or a server that did not know the job turned it down (as one still on
   * the code before it can during a deploy). A join that failed on its own
   * is left as it is.
   */
  async recoverStoryOverlay(
    storyId: string,
  ): Promise<'added' | 'retried' | 'left'> {
    const job = await this.videoQueue.getJob(
      queueJobId('story-overlay', storyId),
    );
    if (!job) {
      await this.enqueueStoryOverlay(storyId);
      return 'added';
    }
    if (
      (await job.isFailed()) &&
      job.failedReason?.startsWith('Unknown job name')
    ) {
      await job.retry('failed');
      return 'retried';
    }
    return 'left';
  }

  /**
   * Makes the stream of a stored video when no job for it is on its way:
   * lost before it was queued, gone from the queue, or over since its upload:
   * failed, as its few tries are seconds apart, or done with the video still
   * without its stream, as when the storage did not say that it was made by
   * the time the video was published. One of this kind is left as it is. It is made for the owner of the file, as
   * at its upload: not while that person is banned or suspended. Always after
   * the new uploads, and outside the count that refuses them when too many
   * wait: many asked for at once, as after an outage, would refuse everyone's.
   */
  async recoverTranscode(url: string): Promise<boolean> {
    const job = await this.transcodeJob(url);
    if (job) {
      const over = (await job.isFailed()) || (await job.isCompleted());
      if (job.data?.recovery || !over) return false;
      // Its id is the one the new job takes.
      await job.remove();
    }
    const data: TranscodeJobData = {
      url,
      userId: (await this.storedFiles.personOwning(url)) ?? undefined,
      recovery: true,
    };
    await this.videoQueue.add('transcode', data, {
      jobId: transcodeJobId(url),
      ...RECOVERY_JOB_OPTIONS,
      priority: AFTER_NEW_UPLOADS_PRIORITY,
    });
    return true;
  }

  /**
   * Why the stream of a video could not be made, once the job that asked for
   * it again failed too.
   */
  async transcodeFailure(url: string): Promise<string | null> {
    const job = await this.transcodeJob(url);
    if (!job?.data?.recovery || !(await job.isFailed())) return null;
    return job.failedReason || 'The stream could not be made';
  }

  private transcodeJob(
    url: string,
  ): Promise<Job<TranscodeJobData> | undefined> {
    return this.videoQueue.getJob(transcodeJobId(url));
  }

  /** Whether no video waits in the queue, neither a new one nor an old one. */
  async isVideoQueueClear(): Promise<boolean> {
    const [waiting, old] = await Promise.all([
      this.videoQueue.getWaitingCount(),
      this.videoQueue.getPrioritizedCount(),
    ]);
    return waiting + old === 0;
  }

  /** Whether an address is of a file this server's storage keeps. */
  ownsUrl(url: string): boolean {
    return this.storageProvider.ownsUrl?.(url) ?? false;
  }

  // Delete a file from the storage provider by its URL.
  // Param url: The file URL to delete
  async deleteFile(fileUrl: string): Promise<void> {
    await this.storageProvider.delete(fileUrl);
    await this.storedFiles.forget([fileUrl]);
  }

  /**
   * Settles the files of a deleted piece of content, once its row is gone:
   * each file no row uses any more is marked detached, readable by its owner
   * only, and is deleted 30 days later by the nightly erasure
   * (eraseExpiredDetachedFiles), not now: deleted content is kept that long.
   * Deletes nothing. Given the transaction that deletes the
   * content's row, the files are settled in it: if this fails, the content
   * is not deleted, so its files can never be left public.
   */
  async releaseContentFiles(
    addresses: Array<string | null | undefined>,
    client?: Parameters<StoredFilesService['release']>[2],
  ): Promise<void> {
    await this.storedFiles.release('', addresses, client);
  }

  /**
   * Deletes the files a piece of content no longer names because the server
   * replaced them (a story's video joined with its painted layer): only its
   * author's own, and only those no other row still uses. Answers the files
   * deleted. A comment or draft a person deletes goes through
   * releaseContentFiles; a post or story waits in Recently deleted first.
   */
  async deleteContentFiles(
    authorProfileId: string,
    addresses: Array<string | null | undefined>,
  ): Promise<string[]> {
    const deletable = await this.storedFiles.release(
      authorProfileId,
      addresses,
    );
    for (const key of deletable) {
      await this.deleteFile(key);
    }
    return deletable;
  }

  /**
   * Deletes the files of content about to be erased, before its rows go:
   * only its author's own, and only those no other row names (the rows being
   * erased, `ignoring`, do not count). A failure stops here and is thrown,
   * so the caller keeps the rows and tries again later. Answers the files
   * deleted.
   */
  async deleteFilesOfErasedContent(
    authorProfileId: string,
    addresses: Array<string | null | undefined>,
    ignoring: IgnoredRows,
  ): Promise<string[]> {
    const erasable = await this.storedFiles.erasableWith(
      authorProfileId,
      addresses,
      ignoring,
    );
    for (const key of erasable) {
      await this.deleteFile(key);
    }
    return erasable;
  }

  /**
   * Schedules durable deletion for a batch of media URLs.
   * - If a Prisma transaction client is provided and OutboxService is available,
   *   the cleanup event is persisted transactionally to the outbox.
   * - Otherwise, if the mediaCleanupQueue is available, it is enqueued directly to BullMQ
   *   with exponential backoff and up to 5 retry attempts.
   * - If neither queue is available, falls back to direct deletion.
   */
  async scheduleMediaDeletion(
    mediaUrls: string[],
    options?: { tx?: Prisma.TransactionClient },
  ): Promise<void> {
    if (!mediaUrls || mediaUrls.length === 0) {
      return;
    }

    const validUrls = Array.from(
      new Set(
        mediaUrls
          .filter(
            (u): u is string => typeof u === 'string' && u.trim().length > 0,
          )
          .map((u) => u.trim()),
      ),
    );

    if (validUrls.length === 0) {
      return;
    }

    // 1. Transactional Outbox path if within transaction
    if (options?.tx && this.outboxService) {
      await this.outboxService.enqueue(options.tx, {
        queueName: 'media-cleanup',
        eventName: 'delete-media-batch',
        payload: { mediaUrls: validUrls },
        options: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: true,
          removeOnFail: false,
        },
      });
      this.logger.log(
        `Enqueued durable media deletion for ${validUrls.length} files via Outbox transaction.`,
      );
      return;
    }

    // 2. Direct BullMQ queue path
    if (this.mediaCleanupQueue) {
      await this.mediaCleanupQueue.add(
        'delete-media-batch',
        { mediaUrls: validUrls },
        {
          attempts: 5,
          backoff: {
            type: 'exponential',
            delay: 2000,
          },
          removeOnComplete: {
            count: 500,
            age: 24 * 3600,
          },
          removeOnFail: {
            count: 1000,
            age: 7 * 24 * 3600,
          },
        },
      );
      this.logger.log(
        `Enqueued durable media deletion for ${validUrls.length} files to BullMQ media-cleanup queue.`,
      );
      return;
    }

    // 3. Fallback when queues are not configured (e.g. lightweight test environments)
    this.logger.debug(
      `Queue not available; deleting ${validUrls.length} media files directly.`,
    );
    for (const url of validUrls) {
      await this.deleteFile(url).catch((err) => {
        this.logger.warn(`Fallback delete failed for ${url}: ${err?.message}`);
      });
    }
  }
}
