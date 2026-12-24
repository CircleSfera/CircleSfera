import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { QUEUE_NAMES } from '../../common/constants/queue-policy.constants.js';
import { queueJobId } from '../../common/utils/queue-job-id.util.js';

/** The name of the job that makes the replay of a broadcast. */
export const LIVE_REPLAY_JOB = 'live-replay';

/**
 * Asks for the replays of recorded broadcasts. They have a queue of their
 * own: one can take hours, and in the queue of the videos it would keep
 * everyone's uploads waiting.
 */
@Injectable()
export class LiveReplaysService {
  constructor(
    @InjectQueue(QUEUE_NAMES.LIVE_REPLAYS) private readonly queue: Queue,
  ) {}

  /** Asks for the replay of a recorded broadcast, once per broadcast. */
  async enqueue(streamId: string): Promise<void> {
    await this.queue.add(
      LIVE_REPLAY_JOB,
      { streamId },
      { jobId: queueJobId(LIVE_REPLAY_JOB, streamId) },
    );
  }

  /**
   * Asks again for the replay of a recording that waits for one when no job
   * for it is kept. 'failed' when its job is over without a replay: one cut
   * short too many times, as by a server that stops, says so nowhere else.
   */
  async recover(streamId: string): Promise<'added' | 'waiting' | 'failed'> {
    const job = await this.queue.getJob(queueJobId(LIVE_REPLAY_JOB, streamId));
    if (!job) {
      await this.enqueue(streamId);
      return 'added';
    }
    return (await job.isFailed()) ? 'failed' : 'waiting';
  }
}
