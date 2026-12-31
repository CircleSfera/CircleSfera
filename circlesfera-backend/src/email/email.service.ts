import { AsyncLocalStorage } from 'node:async_hooks';
import { BrevoClient, BrevoError } from '@getbrevo/brevo';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import {
  DEFAULT_LOCALE,
  toSupportedLocale,
} from '../common/constants/locale.constants.js';
import { QUEUE_NAMES } from '../common/constants/queue-policy.constants.js';
import {
  type AdAfterAppeal,
  type Notice,
  renderNotice,
} from '../notifications/notice-copy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { EMAIL_COPY } from './email-copy.js';
import {
  type EmailContext,
  EmailTemplates,
  type PlanChangeComing,
  type PlanChanged,
  type RenderedEmail,
  type SignInChange,
} from './email-templates.js';
import { TAKES_NEWSLETTERS } from './newsletter-readers.js';
import { NewsletterUnsubscribe } from './newsletter-unsubscribe.js';
import { WaitlistInvitation, WaitlistLeave } from './waitlist-leave.js';

// An address as the logs may show it: the first letter and the domain.
export function maskEmail(address: string): string {
  const at = address.indexOf('@');
  if (at < 1) return '***';
  return `${address[0]}***${address.slice(at)}`;
}

export interface SendMailOptions {
  to: string;
  subject: string;
  html: string;
  // Where an answer to this email goes, when it can be answered.
  replyTo?: string;
  // Extra message headers (the unsubscribe headers of a newsletter).
  headers?: Record<string, string>;
  // An answer staff wrote by hand to someone reached only by email, the
  // notice that a password was changed, or that of the opening to someone of
  // the Waitlist: never held back by the
  // per-recipient ceiling, which receipts, reminders and reset requests
  // anyone can trigger may have filled. Not sent on to the provider.
  outsideRecipientQuota?: boolean;
  // Something waits until this one leaves: with no sends left it is tried
  // again sooner than the others, to be of the first when there are some. Not
  // sent on to the provider.
  goesFirst?: boolean;
  // Something is done only to whoever got this one: where emails cannot leave
  // it fails, instead of being skipped as if it had gone. Not sent on either.
  mustLeave?: boolean;
  // The newsletter this is a copy of, and whose copy: looked at again when it
  // leaves, which may be long after it was queued. Not sent on either.
  newsletter?: NewsletterCopy;
}

export interface NewsletterCopy {
  newsletterId: string;
  userId: string;
}

// How a reset of the second step ended, as its person is told.
export type SecondStepResetOutcome =
  'done' | 'notDone' | 'donePasskeys' | 'notDonePasskeys' | 'objected';

// Where an email handed to the queue is: still to leave, given up for good, or
// gone. The queue forgets the ended ones in time, and then knows of none.
export type QueuedEmailState = 'waiting' | 'givenUp' | 'left' | 'unknown';

// Service for sending transactional emails (verification, password reset, welcome).
// Uses Brevo (formerly Sendinblue) API v3 via the official Node.js SDK (v5+).
// Public methods enqueue via BullMQ rather than calling Brevo inline:
// a synchronous call that only logged-and-swallowed on failure meant a Brevo
// outage silently and permanently lost a password-reset email (1h token) with
// no automatic recovery. deliverMail (called by EmailProcessor) does the
// actual send and throws on a transient failure so BullMQ retries it; a
// permanent (4xx, non-429) BrevoError should NOT be retried -- see
// EmailProcessor, which classifies via isTransientBrevoFailure below.
export const MAX_EMAILS_PER_RECIPIENT_WINDOW = 5;
export const RECIPIENT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

// Brevo refuses an email when the account has no sends left: nothing is wrong
// with the email, and it leaves once there are some again.
export function isOutOfCredits(error: unknown): boolean {
  if (!(error instanceof BrevoError)) return false;
  const code = (error.body as { code?: unknown } | undefined)?.code;
  return error.statusCode === 402 || code === 'not_enough_credits';
}

// A 4xx Brevo error (invalid recipient, malformed payload, bad API key) will
// never succeed on retry. 429 (rate limit) and 5xx/network errors are worth
// retrying. Exported so EmailProcessor can decide UnrecoverableError vs a
// normal throw without duplicating the classification.
export function isTransientBrevoFailure(error: unknown): boolean {
  if (!(error instanceof BrevoError)) {
    return true; // Network/timeout/unknown -- assume transient, worth retrying.
  }
  if (error.statusCode === undefined) {
    return true;
  }
  if (error.statusCode === 429) {
    return true;
  }
  return error.statusCode >= 500;
}

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private brevo: BrevoClient | null = null;
  private readonly recipientSendTimestamps = new Map<string, number[]>();
  // Set while a caller runs that must know an email it sends was queued.
  private readonly mustQueue = new AsyncLocalStorage<true>();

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

  constructor(
    @Inject(ConfigService) private configService: ConfigService,
    @InjectQueue(QUEUE_NAMES.EMAIL_PROCESSING)
    private readonly emailQueue: Queue<SendMailOptions>,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(NewsletterUnsubscribe)
    private readonly newsletterUnsubscribe: NewsletterUnsubscribe,
    @Inject(WaitlistLeave) private readonly waitlistLeave: WaitlistLeave,
    @Inject(WaitlistInvitation)
    private readonly waitlistInvitation: WaitlistInvitation,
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

  private frontendUrl(): string {
    return (
      this.configService.get<string>('FRONTEND_URL') || 'http://localhost:5173'
    );
  }

  // The language of the account that owns the address; the default for an
  // address with no account.
  private async contextFor(email: string): Promise<EmailContext> {
    const user = await this.prisma.user
      .findUnique({ where: { email }, select: { locale: true } })
      .catch(() => null);
    return {
      locale: user?.locale ?? DEFAULT_LOCALE,
      frontendUrl: this.frontendUrl(),
    };
  }

  private async send(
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

  private nameOr(ctx: EmailContext, name: string | null | undefined): string {
    return name?.trim() || EMAIL_COPY[ctx.locale].fallbackName;
  }

  // They can create their account now: what the Waitlist was joined for. The
  // link is theirs alone, and works before sign-ups open to everyone, which
  // the email says when it is so. Never held back by the ceiling of emails to
  // one address: nobody is told twice in a day.
  async sendWaitlistOpenEmail(
    email: string,
    locale: EmailContext['locale'],
    beforeEveryone: boolean,
  ) {
    const token = encodeURIComponent(
      this.waitlistInvitation.tokenForEmail(email),
    );
    const signUpUrl = `${this.frontendUrl()}/accounts/signup?token=${token}`;
    await this.sendToWaitlist(
      email,
      locale,
      (ctx, leaveUrl) =>
        EmailTemplates.waitlistOpen(ctx, {
          signUpUrl,
          leaveUrl,
          beforeEveryone,
        }),
      true,
    );
  }

  private async sendToWaitlist(
    email: string,
    locale: EmailContext['locale'],
    write: (ctx: EmailContext, leaveUrl: string) => RenderedEmail,
    outsideRecipientQuota = false,
  ) {
    const frontendUrl = this.frontendUrl();
    const token = encodeURIComponent(this.waitlistLeave.tokenForEmail(email));
    await this.send(
      email,
      write(
        { locale, frontendUrl },
        `${frontendUrl}/waitlist/leave?token=${token}`,
      ),
      undefined,
      this.oneClick(`${frontendUrl}/api/v1/waitlist/leave?token=${token}`),
      outsideRecipientQuota,
    );
  }

  // The headers that let a mail client offer its own button to leave, with
  // one click and no page (RFC 8058).
  private oneClick(url: string) {
    return {
      'List-Unsubscribe': `<${url}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    };
  }

  // Email verification link for a newly registered account.
  async sendVerificationEmail(email: string, token: string) {
    const ctx = await this.contextFor(email);
    const url = `${ctx.frontendUrl}/verify-email?token=${token}`;

    if (this.configService.get('NODE_ENV') !== 'production') {
      this.logger.debug(`[DEV ONLY] Verification link for ${email}: ${url}`);
    }

    await this.send(email, EmailTemplates.verification(ctx, url));
  }

  // Password-reset link (the token expires in 1 hour).
  async sendPasswordResetEmail(email: string, token: string) {
    const ctx = await this.contextFor(email);
    const url = `${ctx.frontendUrl}/reset-password?token=${token}`;
    await this.send(email, EmailTemplates.passwordReset(ctx, url));
  }

  // The password of a sign-in was changed in the settings. Sent to the
  // email of that sign-in, which may not be the account's, so the language
  // of the account is given. It links to the page that asks for a reset
  // link, never to a reset token. It goes out even when reset requests have
  // filled the recipient's ceiling: someone who changed the password with a
  // stolen session could otherwise keep the owner from hearing of it.
  async sendPasswordChangedEmail(
    email: string,
    locale: EmailContext['locale'],
  ) {
    await this.sendSecurityNotice(
      email,
      locale,
      EmailTemplates.passwordChanged,
    );
  }

  // A recovery code of a sign-in was used: to come in, with how many are
  // left, or to turn two-step verification off (`null`: none is left). Sent
  // as the notice of a changed password is.
  async sendRecoveryCodeUsedEmail(
    email: string,
    locale: EmailContext['locale'],
    left: number | null,
  ) {
    await this.sendSecurityNotice(email, locale, (ctx, resetUrl) =>
      EmailTemplates.recoveryCodeUsed(ctx, resetUrl, left),
    );
  }

  // New recovery codes took the place of the ones a sign-in had. Sent as the
  // notice of a changed password is.
  async sendRecoveryCodesMadeEmail(
    email: string,
    locale: EmailContext['locale'],
  ) {
    await this.sendSecurityNotice(
      email,
      locale,
      EmailTemplates.recoveryCodesMade,
    );
  }

  // Someone came in from a device the account had not been used from. Sent as
  // the notice of a changed password is.
  async sendNewSignInEmail(
    email: string,
    locale: EmailContext['locale'],
    from: { userAgent?: string | null; at: Date },
  ) {
    await this.sendSecurityNotice(email, locale, (ctx, resetUrl) =>
      EmailTemplates.newSignIn(ctx, resetUrl, from),
    );
  }

  // A way to sign in was changed in the settings: the second step turned on
  // or off, a passkey added, the Profile of `username` moved to another
  // sign-in. Sent as the notice of a changed password is.
  async sendSignInChangedEmail(
    email: string,
    locale: EmailContext['locale'],
    change: SignInChange,
    username?: string,
  ) {
    await this.sendSecurityNotice(email, locale, (ctx, resetUrl) =>
      EmailTemplates.signInChanged(ctx, resetUrl, change, username),
    );
  }

  // Two-step verification is to be taken off a sign-in whose person lost it:
  // to be confirmed or, once confirmed, when it will be. The link carries the
  // token that confirms or stops it. Never held back, as the notice of a
  // changed password, and put before the emails that wait. The job is named by
  // the caller, who looks at it later: nothing is done to whoever was not told.
  async sendSecondStepResetEmail(
    email: string,
    locale: EmailContext['locale'],
    step: 'asked' | 'waiting' | 'askedPasskeys' | 'waitingPasskeys',
    { token, jobId, endsAt }: { token: string; jobId: string; endsAt?: Date },
  ) {
    const ctx = { locale, frontendUrl: this.frontendUrl() };
    const url = `${ctx.frontendUrl}/accounts/two-step-reset?token=${token}`;
    const mail = EmailTemplates.secondStepReset(ctx, step, url, endsAt);
    await this.queueMail(
      {
        to: email,
        ...mail,
        outsideRecipientQuota: true,
        goesFirst: true,
        mustLeave: true,
      },
      { jobId, lifo: true },
    );
  }

  // How it ended: it was done, or it was not. Answered, not sent: the
  // caller keeps it with what it did, so that it is not lost.
  secondStepResetOutcomeMail(
    email: string,
    locale: EmailContext['locale'],
    step: SecondStepResetOutcome,
  ): SendMailOptions {
    const ctx = { locale, frontendUrl: this.frontendUrl() };
    const { subject, html } = EmailTemplates.secondStepReset(
      ctx,
      step,
      step === 'done' || step === 'donePasskeys'
        ? `${ctx.frontendUrl}/accounts/login`
        : `${ctx.frontendUrl}/support`,
    );
    return {
      to: email,
      subject,
      html,
      outsideRecipientQuota: true,
      goesFirst: true,
    };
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

  private async sendSecurityNotice(
    email: string,
    locale: EmailContext['locale'],
    write: (ctx: EmailContext, resetUrl: string) => RenderedEmail,
  ) {
    const ctx = { locale, frontendUrl: this.frontendUrl() };
    await this.send(
      email,
      write(ctx, `${ctx.frontendUrl}/forgot-password`),
      undefined,
      undefined,
      true,
    );
  }

  // The one-time link that lets a member of staff enrol the authenticator
  // of their staff access (it expires in 24 hours). The link is never logged.
  async sendStaffEnrolmentEmail(email: string, url: string) {
    const ctx = await this.contextFor(email);
    await this.send(email, EmailTemplates.staffEnrolment(ctx, url));
  }

  // Staff-written broadcast; the content may contain basic HTML.
  // A newsletter. Sent to an account, it carries a link in its footer and
  // the List-Unsubscribe headers (one click, RFC 8058) that leave the
  // newsletter without signing in. A staff test copy has no account and
  // carries neither. Each copy has a name in the queue: queued again, when the
  // answer of the queue was lost, it is still one.
  async sendBroadcastEmail(
    email: string,
    subject: string,
    title: string,
    content: string,
    buttonText?: string,
    buttonUrl?: string,
    copy?: NewsletterCopy,
  ) {
    const ctx = await this.contextFor(email);
    const token = copy
      ? encodeURIComponent(this.newsletterUnsubscribe.tokenFor(copy.userId))
      : undefined;
    const written = EmailTemplates.broadcast(
      ctx,
      subject,
      title,
      content,
      buttonText,
      buttonUrl,
      token && `${ctx.frontendUrl}/newsletter/unsubscribe?token=${token}`,
    );
    if (!copy) return this.send(email, written);
    await this.queueMail(
      {
        to: email,
        subject: written.subject,
        html: written.html,
        headers: this.oneClick(
          `${ctx.frontendUrl}/api/v1/newsletter/unsubscribe?token=${token}`,
        ),
        newsletter: copy,
      },
      { jobId: `newsletter-${copy.newsletterId}-${copy.userId}` },
    );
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

  // A notice of illegal content: the receipt, in the notifier's language.
  async sendNoticeReceivedEmail(
    email: string,
    locale: EmailContext['locale'],
    url: string,
    ref: string,
  ) {
    await this.send(
      email,
      EmailTemplates.noticeReceived(
        { locale, frontendUrl: this.frontendUrl() },
        url,
        ref,
      ),
    );
  }

  // The decision on a notice of illegal content, with the reasons.
  async sendNoticeDecidedEmail(
    email: string,
    locale: EmailContext['locale'],
    url: string,
    actioned: boolean,
    reasons: string,
  ) {
    await this.send(
      email,
      EmailTemplates.noticeDecided(
        { locale, frontendUrl: this.frontendUrl() },
        url,
        actioned,
        reasons,
      ),
    );
  }

  // The account was closed automatically: the identity check showed an age
  // under 16. Says so, and how to ask a person to review it. Answered, not
  // sent: the caller keeps it with the deactivation, so that it is not lost.
  async underMinimumAgeMail(
    email: string,
    name?: string | null,
  ): Promise<SendMailOptions> {
    const ctx = await this.contextFor(email);
    const rendered = EmailTemplates.underMinimumAge(
      ctx,
      this.nameOr(ctx, name),
    );
    return { to: email, subject: rendered.subject, html: rendered.html };
  }

  // The account was suspended by staff.
  async sendAccountBannedEmail(email: string, name?: string | null) {
    const ctx = await this.contextFor(email);
    await this.send(
      email,
      EmailTemplates.accountBanned(ctx, this.nameOr(ctx, name)),
    );
  }

  // Staff removed one of the account's posts.
  async sendPostRemovedEmail(
    email: string,
    name: string | null | undefined,
    reason?: string,
  ) {
    const ctx = await this.contextFor(email);
    await this.send(
      email,
      EmailTemplates.postRemoved(ctx, this.nameOr(ctx, name), reason),
    );
  }

  // Staff removed several of the account's posts at once: one notice.
  async sendPostsRemovedEmail(
    email: string,
    name: string | null | undefined,
    count: number,
  ) {
    const ctx = await this.contextFor(email);
    await this.send(
      email,
      EmailTemplates.postsRemoved(ctx, this.nameOr(ctx, name), count),
    );
  }

  // Outcome of an appeal, with the staff notes when there are any.
  async sendAppealDecisionEmail(
    email: string,
    name: string | null | undefined,
    approved: boolean,
    notes?: string,
    // What is left before the ad of the appeal is shown.
    adNext?: AdAfterAppeal,
  ) {
    const ctx = await this.contextFor(email);
    await this.send(
      email,
      EmailTemplates.appealDecision(
        ctx,
        this.nameOr(ctx, name),
        approved,
        notes,
        adNext,
      ),
    );
  }

  // The requested data export can be downloaded.
  async sendDataExportReadyEmail(
    email: string,
    name: string | null | undefined,
    url: string,
  ) {
    const ctx = await this.contextFor(email);
    await this.send(
      email,
      EmailTemplates.dataExportReady(ctx, this.nameOr(ctx, name), url),
    );
  }

  // Staff reply to a support request.
  async sendSupportReplyEmail(
    email: string,
    originalSubject: string,
    replyText: string,
    // The request the reply belongs to: the email links to its page.
    ticketId?: string,
    // The address of the request: with it the email can be answered.
    replyTo?: string,
  ) {
    const ctx = await this.contextFor(email);
    await this.send(
      email,
      EmailTemplates.supportReply(
        ctx,
        originalSubject,
        replyText,
        ticketId
          ? `${ctx.frontendUrl}/support/requests/${encodeURIComponent(ticketId)}`
          : undefined,
        !!replyTo,
      ),
      replyTo,
    );
  }

  // The team is waiting for the requester's answer in a request.
  async sendSupportReminderEmail(
    email: string,
    originalSubject: string,
    reference: number,
    ticketId: string,
    solvedInDays: number,
    replyTo?: string,
  ) {
    const ctx = await this.contextFor(email);
    await this.send(
      email,
      EmailTemplates.supportReminder(
        ctx,
        originalSubject,
        reference,
        solvedInDays,
        `${ctx.frontendUrl}/support/requests/${encodeURIComponent(ticketId)}`,
        !!replyTo,
      ),
      replyTo,
    );
  }

  // A request sent without signing in. Its language is the one the form
  // gave, never the one of an account that has the same address: the address
  // proves nothing. The emails link to the support form, which needs no
  // session, and not to the request's page, which does.
  private guestContext(locale: string | null): EmailContext {
    return {
      locale: locale ? toSupportedLocale(locale) : DEFAULT_LOCALE,
      frontendUrl: this.frontendUrl(),
    };
  }

  // Confirms the request: its reference and fixed text, nothing the sender
  // wrote.
  async sendSupportGuestReceivedEmail(
    email: string,
    locale: string | null,
    reference: number,
  ) {
    const ctx = this.guestContext(locale);
    await this.send(email, EmailTemplates.supportGuestReceived(ctx, reference));
  }

  // The team's answer itself, with how to go on. It is the only way the
  // answer reaches them, and staff wrote it by hand: no ceiling holds it
  // back.
  async sendSupportGuestReplyEmail(
    email: string,
    locale: string | null,
    reference: number,
    replyText: string,
    replyTo?: string,
  ) {
    const ctx = this.guestContext(locale);
    await this.send(
      email,
      EmailTemplates.supportGuestReply(
        ctx,
        reference,
        replyText,
        `${ctx.frontendUrl}/support`,
        !!replyTo,
      ),
      replyTo,
      undefined,
      true,
    );
  }

  async sendSupportGuestReminderEmail(
    email: string,
    locale: string | null,
    reference: number,
    solvedInDays: number,
    replyTo?: string,
  ) {
    const ctx = this.guestContext(locale);
    await this.send(
      email,
      EmailTemplates.supportGuestReminder(
        ctx,
        reference,
        solvedInDays,
        `${ctx.frontendUrl}/support`,
        !!replyTo,
      ),
      replyTo,
    );
  }

  // To someone whose email matched no request: where a request is opened.
  async sendSupportUnmatchedEmail(email: string) {
    const ctx = await this.contextFor(email);
    await this.send(
      email,
      EmailTemplates.supportUnmatched(ctx, `${ctx.frontendUrl}/support`),
    );
  }

  // Receipt for a platform subscription.
  async sendSubscriptionReceipt(
    email: string,
    planName: string,
    amount: string,
  ) {
    const ctx = await this.contextFor(email);
    await this.send(
      email,
      EmailTemplates.subscriptionReceipt(ctx, planName, amount),
    );
  }

  // A plan was cancelled: it lasts until the end of the period paid.
  async sendPlanCancelledEmail(
    email: string,
    planName: string,
    username: string,
    endsAt: Date,
  ) {
    const ctx = await this.contextFor(email);
    await this.send(
      email,
      EmailTemplates.planCancelled(ctx, planName, username, endsAt),
    );
  }

  // The plan is a higher-priced one from today.
  async sendPlanChangedEmail(email: string, change: PlanChanged) {
    const ctx = await this.contextFor(email);
    await this.send(email, EmailTemplates.planChanged(ctx, change));
  }

  // A lower-priced plan comes at the next renewal.
  async sendPlanChangeComingEmail(email: string, change: PlanChangeComing) {
    const ctx = await this.contextFor(email);
    await this.send(email, EmailTemplates.planChangeComing(ctx, change));
  }

  async sendPlanResumedEmail(
    email: string,
    planName: string,
    username: string,
    renewsAt: Date,
    // The lower-priced plan that comes that day, when one does.
    nextPlanName?: string,
  ) {
    const ctx = await this.contextFor(email);
    await this.send(
      email,
      EmailTemplates.planResumed(
        ctx,
        planName,
        username,
        renewsAt,
        nextPlanName,
      ),
    );
  }

  // A plan was withdrawn from within 14 days: it ended at once and the
  // unused part, in cents, is refunded.
  async sendPlanWithdrawnEmail(
    email: string,
    planName: string,
    username: string,
    refundCents: number,
    currency: string,
    owedByTeamCents = 0,
  ) {
    const ctx = await this.contextFor(email);
    await this.send(
      email,
      EmailTemplates.planWithdrawn(
        ctx,
        planName,
        username,
        refundCents,
        currency,
        owedByTeamCents,
      ),
    );
  }

  // The code that shows a company controls an address on its domain, in
  // the language of the person who applies. The code is never logged.
  async sendCompanyDomainCode(
    to: string,
    code: string,
    applicantEmail?: string | null,
  ) {
    const ctx = await this.contextFor(applicantEmail ?? to);
    await this.send(to, EmailTemplates.companyDomainCode(ctx, code));
  }

  // The decision on a company verification, in the person's language; the
  // text is the notice they also read in the app.
  async sendCompanyVerificationDecided(email: string, notice: Notice) {
    const ctx = await this.contextFor(email);
    await this.send(
      email,
      EmailTemplates.companyDecided(
        ctx,
        notice.key === 'company_verified',
        renderNotice(ctx.locale, notice),
      ),
    );
  }

  // Enqueue an email for delivery. Returns as soon as the job is
  // queued -- callers never block on Brevo's actual response time, and a
  // transient Brevo failure gets BullMQ's retry/backoff instead of being
  // silently dropped. See deliverMail for the actual send.
  private async queueMail(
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
      // Callers (e.g. AuthService) call this after their own DB mutation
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
  // by feature code -- use the sendXEmail methods above, which queue.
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
