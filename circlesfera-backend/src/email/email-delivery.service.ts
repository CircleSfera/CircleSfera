import { AsyncLocalStorage } from 'node:async_hooks';
import { BrevoClient } from '@getbrevo/brevo';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import { DEFAULT_LOCALE } from '../common/constants/locale.constants.js';
import { QUEUE_NAMES } from '../common/constants/queue-policy.constants.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { EmailContext, RenderedEmail } from './email-templates.js';
import { TAKES_NEWSLETTERS } from './newsletter-readers.js';
import {
  maskEmail,
  type NewsletterCopy,
  type SendMailOptions,
} from './outgoing-email.js';

// Where an email handed to the queue is: still to leave, given up for good, or
// gone. The queue forgets the ended ones in time, and then knows of none.
export type QueuedEmailState = 'waiting' | 'givenUp' | 'left' | 'unknown';

export const MAX_EMAILS_PER_RECIPIENT_WINDOW = 5;
export const RECIPIENT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

// How every email leaves. The services that write them hand them over here, and
// they go to a queue rather than to Brevo inline: a call that failed there
// would lose for good a password-reset email (1h token). deliverMail, called by
// EmailProcessor, does the actual send and throws on a transient failure so
// that the queue tries it again; one that will never succeed is not tried
// again (isTransientBrevoFailure).
@Injectable()
export class EmailDeliveryService {
  private readonly logger = new Logger(EmailDeliveryService.name);

  private brevo: BrevoClient | null = null;
  private readonly recipientSendTimestamps = new Map<string, number[]>();
  // Set while a caller runs that must know an email it sends was queued.
  private readonly mustQueue = new AsyncLocalStorage<true>();

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
    @InjectQueue(QUEUE_NAMES.EMAIL_PROCESSING)
    private readonly emailQueue: Queue<SendMailOptions>,
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {
    const apiKey = this.configService.get<string>('BREVO_API_KEY');
    if (apiKey) {
      this.brevo = new BrevoClient({
        apiKey,
        timeoutInSeconds: 15,
        // A single SDK-level retry for a quick network blip; BullMQ's
        // 4-attempt exponential backoff (see queue-policy.constants.ts)
        // handles the broader retry window -- no need to compound both.
        maxRetries: 1,
      });
    } else {
      this.logger.warn(
        'BREVO_API_KEY is not configured. Email sending will be skipped.',
      );
    }
  }

  /**
   * Runs `act`, and fails it when an email it sends cannot be queued, where
   * every other caller has the failure logged and goes on. For a caller that
   * answers someone who sends again what failed: the Help Desk, which
   * otherwise takes the email as sent and the requester never gets it.
   */
  failingWhenUnqueued<T>(act: () => Promise<T>): Promise<T> {
    return this.mustQueue.run(true, act);
  }

  /**
   * Runs `act` as every other caller runs, outside `failingWhenUnqueued`:
   * for work started from inside it that goes on on its own, such as an
   * event its listeners handle, whose emails are not the caller's to answer
   * for.
   */
  asUsual<T>(act: () => T): T {
    return this.mustQueue.exit(act);
  }

  /** Whether emails leave at all: without a key each is skipped, and only a
   * line in the log says so. */
  get sends(): boolean {
    return this.brevo !== null;
  }

  frontendUrl(): string {
    return (
      this.configService.get<string>('FRONTEND_URL') || 'http://localhost:5173'
    );
  }

  // The language of the account that owns the address; the default for an
  // address with no account.
  async contextFor(email: string): Promise<EmailContext> {
    const user = await this.prisma.user
      .findUnique({ where: { email }, select: { locale: true } })
      .catch(() => null);
    return {
      locale: user?.locale ?? DEFAULT_LOCALE,
      frontendUrl: this.frontendUrl(),
    };
  }

  async send(
    to: string,
    email: RenderedEmail,
    replyTo?: string,
    headers?: Record<string, string>,
    outsideRecipientQuota = false,
  ): Promise<void> {
    await this.queueMail({
      to,
      subject: email.subject,
      html: email.html,
      ...(replyTo && { replyTo }),
      ...(headers && { headers }),
      ...(outsideRecipientQuota && { outsideRecipientQuota }),
    });
  }

  /** How many emails are still to leave, those that leave right now and those
   * that wait to be tried again included. */
  async waitingEmails(): Promise<number> {
    const counts = await this.emailQueue.getJobCounts(
      'wait',
      'active',
      'delayed',
    );
    return counts.wait + counts.active + counts.delayed;
  }

  /** Where the email of a job is, by the name its caller gave it. */
  async queuedEmailState(jobId: string): Promise<QueuedEmailState> {
    const job = await this.emailQueue.getJob(jobId);
    const state = (await job?.getState()) ?? 'unknown';
    if (state === 'unknown') return 'unknown';
    if (state === 'failed') return 'givenUp';
    return state === 'completed' ? 'left' : 'waiting';
  }

  /**
   * Takes an email out of the queue, when what it says is no longer so. One
   * that is leaving at that moment is not: answers whether it is out.
   */
  async dropQueuedEmail(jobId: string): Promise<boolean> {
    const job = await this.emailQueue.getJob(jobId);
    try {
      await job?.remove();
      return true;
    } catch (error) {
      // Named, never its message: it may hold the address.
      this.logger.warn(
        `Email ${jobId} was not taken out of the queue: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
      return false;
    }
  }

  /** Whether a copy is still to be sent: its person takes newsletters, and staff
   * did not stop that one. */
  async isStillWanted({
    newsletterId,
    userId,
  }: NewsletterCopy): Promise<boolean> {
    const [reader, going] = await Promise.all([
      this.prisma.user.findFirst({
        where: { id: userId, ...TAKES_NEWSLETTERS },
        select: { id: true },
      }),
      this.prisma.newsletter.findFirst({
        where: { id: newsletterId, status: { not: 'STOPPED' } },
        select: { id: true },
      }),
    ]);
    return reader !== null && going !== null;
  }

  // Enqueue an email for delivery. Returns as soon as the job is
  // queued -- callers never block on Brevo's actual response time, and a
  // transient Brevo failure gets BullMQ's retry/backoff instead of being
  // silently dropped. See deliverMail for the actual send.
  async queueMail(
    options: SendMailOptions,
    job?: { jobId: string; lifo?: boolean },
  ): Promise<void> {
    if (!this.brevo) {
      this.logger.warn(
        `Skipping email send to ${maskEmail(options.to)}: BREVO_API_KEY not set.`,
      );
      return;
    }
    try {
      await this.emailQueue.add(
        'send-transactional-email',
        options,
        ...(job ? [job] : []),
      );
    } catch (error) {
      // Callers (e.g. RegistrationService) call this after their own DB mutation
      // (user created, reset token stored) -- a Redis/BullMQ enqueue failure
      // must not fail their HTTP response on top of that, same principle as
      // the old inline design. Logged, not retried: retrying the enqueue
      // itself (as opposed to the send, which BullMQ already retries once
      // queued) is not implemented here.
      this.logger.error(
        `Failed to queue email to ${maskEmail(options.to)}`,
        error,
      );
      if (this.mustQueue.getStore()) throw error;
    }
  }

  // Performs the actual Brevo send. Called by EmailProcessor, not directly
  // by feature code -- use the sendXEmail methods of the other services, which queue.
  // Throws on failure so the caller (EmailProcessor) can retry via BullMQ;
  // does NOT throw for a suppressed (quota-exceeded) send, since that isn't
  // a failure worth retrying, nor for one skipped with no key, unless it must
  // leave.
  async deliverMail(options: SendMailOptions): Promise<void> {
    if (!this.brevo) {
      if (options.mustLeave) {
        throw new Error('Emails cannot leave: BREVO_API_KEY not set.');
      }
      this.logger.warn(
        `Skipping email send to ${maskEmail(options.to)}: BREVO_API_KEY not set.`,
      );
      return;
    }

    if (options.newsletter && !(await this.isStillWanted(options.newsletter))) {
      return;
    }

    if (!options.outsideRecipientQuota && !this.withinRecipientQuota(options)) {
      return;
    }

    const fromEmail =
      this.configService.get<string>('EMAIL_FROM') || 'noreply@circlesfera.com';
    const fromName =
      this.configService.get<string>('EMAIL_FROM_NAME') || 'CircleSfera';

    try {
      await this.brevo.transactionalEmails.sendTransacEmail({
        subject: options.subject,
        htmlContent: options.html,
        sender: { email: fromEmail, name: fromName },
        to: [{ email: options.to }],
        ...(options.replyTo && { replyTo: { email: options.replyTo } }),
        ...(options.headers && { headers: options.headers }),
      });
      this.logger.log(`Email sent to ${maskEmail(options.to)}`);
    } catch (error: unknown) {
      this.logger.error(
        `Failed to send email to ${maskEmail(options.to)}.`,
        error,
      );
      throw error;
    }
  }

  // Counts one more email to this recipient, or says it is over the
  // ceiling of its window and must be held back.
  private withinRecipientQuota(options: SendMailOptions): boolean {
    const normalizedTo = options.to.trim().toLowerCase();
    const now = Date.now();
    const timestamps = (
      this.recipientSendTimestamps.get(normalizedTo) || []
    ).filter((ts) => now - ts < RECIPIENT_WINDOW_MS);

    if (timestamps.length >= MAX_EMAILS_PER_RECIPIENT_WINDOW) {
      // Neither the whole address nor the subject, which can carry what
      // someone wrote, goes to the logs.
      this.logger.warn(
        `Email quota exceeded for recipient ${maskEmail(normalizedTo)} (${timestamps.length}/${MAX_EMAILS_PER_RECIPIENT_WINDOW} in ${RECIPIENT_WINDOW_MS / 60000}m). Suppressing an email.`,
      );
      return false;
    }

    timestamps.push(now);
    this.recipientSendTimestamps.set(normalizedTo, timestamps);

    // Periodic map cleanup to bound memory footprint
    if (this.recipientSendTimestamps.size > 5000) {
      for (const [key, list] of this.recipientSendTimestamps.entries()) {
        const active = list.filter((ts) => now - ts < RECIPIENT_WINDOW_MS);
        if (active.length === 0) {
          this.recipientSendTimestamps.delete(key);
        } else {
          this.recipientSendTimestamps.set(key, active);
        }
      }
    }
    return true;
  }
}
