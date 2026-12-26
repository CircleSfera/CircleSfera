import { Processor, WorkerHost } from '@nestjs/bullmq';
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
  constructor(private readonly distribution: PostDistributionService) {
    super();
  }

  async process(job: Job<PostPublishedJob>): Promise<void> {
    if (job.name !== POST_PUBLISHED_JOB || !job.data?.postId) {
      throw new UnrecoverableError(`Not a job of a post: ${job.name}`);
    }
    const { postId, moderationUnchecked } = job.data;
    await this.distribution.sendOut(postId, { moderationUnchecked });
  }
}
