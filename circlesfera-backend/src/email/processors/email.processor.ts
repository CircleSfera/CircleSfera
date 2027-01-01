import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { DelayedError, type Job, UnrecoverableError } from 'bullmq';
import {
  getWorkerOptions,
  QUEUE_NAMES,
} from '../../common/constants/queue-policy.constants.js';
import { isOutOfCredits, isTransientBrevoFailure } from '../brevo-failures.js';
import { EmailDeliveryService } from '../email-delivery.service.js';
import { isNewsletterTime } from '../newsletter-hours.js';
import { maskEmail, type SendMailOptions } from '../outgoing-email.js';

// An email refused because no sends are left is tried again every hour, for two
// days: the allowance of a day comes back within one.
const CREDITS_WAIT_MS = 60 * 60 * 1000;
// One that goes first asks more often, to be there before the rest.
const CREDITS_SHORT_WAIT_MS = 5 * 60 * 1000;
const CREDITS_PATIENCE_MS = 48 * 60 * 60 * 1000;
// A copy of a newsletter that would leave at night asks again until it is day.
const NIGHT_WAIT_MS = 60 * 60 * 1000;

@Processor(
  QUEUE_NAMES.EMAIL_PROCESSING,
  getWorkerOptions(QUEUE_NAMES.EMAIL_PROCESSING),
)
export class EmailProcessor extends WorkerHost {
  private readonly logger = new Logger(EmailProcessor.name);

  constructor(
    @Inject(EmailDeliveryService)
    private readonly delivery: EmailDeliveryService,
  ) {
    super();
  }

  async process(
    job: Job<SendMailOptions, void, string>,
    token?: string,
  ): Promise<void> {
    if (job.name !== 'send-transactional-email') {
      throw new UnrecoverableError(
        `Unknown job name in email queue: ${job.name}`,
      );
    }

    if (job.data.newsletter && !isNewsletterTime()) {
      await job.moveToDelayed(Date.now() + NIGHT_WAIT_MS, token);
      throw new DelayedError();
    }

    try {
      await this.delivery.deliverMail(job.data);
    } catch (error) {
      if (
        isOutOfCredits(error) &&
        Date.now() - job.timestamp < CREDITS_PATIENCE_MS
      ) {
        this.logger.warn(
          `No sends left at Brevo: the email to ${maskEmail(job.data.to)} waits`,
        );
        // Waiting is no failure: it takes none of the email's tries.
        const wait = job.data.goesFirst
          ? CREDITS_SHORT_WAIT_MS
          : CREDITS_WAIT_MS;
        await job.moveToDelayed(Date.now() + wait, token);
        throw new DelayedError();
      }
      // A permanent Brevo failure (4xx other than 429) will never succeed
      // on retry -- don't burn the queue's remaining attempts on it.
      if (!isTransientBrevoFailure(error)) {
        const message = error instanceof Error ? error.message : String(error);
        const to = maskEmail(job.data.to);
        this.logger.warn(
          `Permanent Brevo failure for ${to}, not retrying: ${message}`,
        );
        throw new UnrecoverableError(
          `Permanent Brevo failure for ${to}: ${message}`,
        );
      }
      throw error;
    }
  }
}
