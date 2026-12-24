import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { DelayedError, type Job, UnrecoverableError } from 'bullmq';
import {
  getWorkerOptions,
  QUEUE_NAMES,
} from '../../common/constants/queue-policy.constants.js';
import { LIVE_REPLAY_JOB } from '../services/live-replays.service.js';
import { LiveReplayMaker } from './live-replay.maker.js';

/** How long a replay waits for room on the disk before it is looked at again. */
export const ROOM_WAIT_MS = 30 * 60 * 1000;

/** Makes the replays of recorded broadcasts, one at a time. */
@Processor(QUEUE_NAMES.LIVE_REPLAYS, getWorkerOptions(QUEUE_NAMES.LIVE_REPLAYS))
export class LiveReplayProcessor extends WorkerHost {
  private readonly logger = new Logger(LiveReplayProcessor.name);

  constructor(private readonly replays: LiveReplayMaker) {
    super();
  }

  /**
   * Makes the replay of a broadcast. Without room for it on the disk it
   * waits, which uses up none of its tries. Once every try failed, the
   * recording is marked failed; the recorder's file is kept until the
   * nightly clean-up.
   */
  async process(
    job: Job<{ streamId?: string }>,
    token?: string,
  ): Promise<void> {
    if (job.name !== LIVE_REPLAY_JOB) {
      throw new UnrecoverableError(
        `Unknown job name in live-replays queue: ${job.name}`,
      );
    }
    const streamId = job.data?.streamId;
    if (!(await this.replays.hasRoom(streamId))) {
      this.logger.error(
        `The replay of broadcast ${streamId} waits: the disk has no room for it`,
      );
      await job.moveToDelayed(Date.now() + ROOM_WAIT_MS, token);
      throw new DelayedError();
    }
    try {
      await this.replays.make(streamId);
    } catch (error) {
      const finalAttempt =
        error instanceof UnrecoverableError ||
        (job.attemptsMade ?? 0) + 1 >= (job.opts?.attempts ?? 1);
      if (finalAttempt) {
        await this.replays.markFailed(streamId).catch(() => undefined);
      }
      throw error;
    }
  }
}
