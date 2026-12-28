import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { type Job, UnrecoverableError } from 'bullmq';
import {
  getWorkerOptions,
  QUEUE_NAMES,
} from '../../common/constants/queue-policy.constants.js';
import {
  POST_PUBLISHED_JOB,
  PostDistributionService,
  type PostPublishedJob,
} from '../services/post-distribution.service.js';

/** Sends out each post once it is published; a failure is tried again. */
@Processor(
  QUEUE_NAMES.POSTS_PROCESSING,
  getWorkerOptions(QUEUE_NAMES.POSTS_PROCESSING),
)
export class PostsProcessor extends WorkerHost {
  private readonly logger = new Logger(PostsProcessor.name);

  constructor(private readonly distribution: PostDistributionService) {
    super();
  }

  async process(job: Job<PostPublishedJob>): Promise<void> {
    if (job.name !== POST_PUBLISHED_JOB || !job.data?.postId) {
      throw new UnrecoverableError(`Not a job of a post: ${job.name}`);
    }
    const { postId, moderationUnchecked, wasScheduled } = job.data;
    try {
      await this.distribution.sendOut(postId, {
        moderationUnchecked,
        ...(wasScheduled && { wasScheduled }),
      });
    } catch (error) {
      const last = job.attemptsMade + 1 >= (job.opts?.attempts ?? 1);
      const message = `Post ${postId} was not sent out${last ? ', and is not tried again' : ''}`;
      if (last) this.logger.error(message, error);
      else this.logger.warn(message, error);
      throw error;
    }
  }
}
