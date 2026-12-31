import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Notice, renderNotice } from '../notifications/notice-copy.js';
import { nameOr } from './email-copy.js';
import { EmailDeliveryService } from './email-delivery.service.js';
import {
  type EmailContext,
  EmailTemplates,
  type RenderedEmail,
  type SignInChange,
} from './email-templates.js';
import type { SendMailOptions } from './outgoing-email.js';

// How a reset of the second step ended, as its person is told.
export type SecondStepResetOutcome =
  'done' | 'notDone' | 'donePasskeys' | 'notDonePasskeys' | 'objected';

// The emails about someone's own account: getting in, what changed in how they
// get in, their data and what they show of who they are.
@Injectable()
export class AccountEmailsService {
  private readonly logger = new Logger(AccountEmailsService.name);

  constructor(
    @Inject(EmailDeliveryService)
    private readonly delivery: EmailDeliveryService,
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {}

  // Email verification link for a newly registered account.
  async sendVerificationEmail(email: string, token: string) {
    const ctx = await this.delivery.contextFor(email);
    const url = `${ctx.frontendUrl}/verify-email?token=${token}`;

    if (this.configService.get('NODE_ENV') !== 'production') {
      this.logger.debug(`[DEV ONLY] Verification link for ${email}: ${url}`);
    }

    await this.delivery.send(email, EmailTemplates.verification(ctx, url));
  }

  // Password-reset link (the token expires in 1 hour).
  async sendPasswordResetEmail(email: string, token: string) {
    const ctx = await this.delivery.contextFor(email);
    const url = `${ctx.frontendUrl}/reset-password?token=${token}`;
    await this.delivery.send(email, EmailTemplates.passwordReset(ctx, url));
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
    const ctx = { locale, frontendUrl: this.delivery.frontendUrl() };
    const url = `${ctx.frontendUrl}/accounts/two-step-reset?token=${token}`;
    const mail = EmailTemplates.secondStepReset(ctx, step, url, endsAt);
    await this.delivery.queueMail(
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
    const ctx = { locale, frontendUrl: this.delivery.frontendUrl() };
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

  private async sendSecurityNotice(
    email: string,
    locale: EmailContext['locale'],
    write: (ctx: EmailContext, resetUrl: string) => RenderedEmail,
  ) {
    const ctx = { locale, frontendUrl: this.delivery.frontendUrl() };
    await this.delivery.send(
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
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(email, EmailTemplates.staffEnrolment(ctx, url));
  }

  // The account was closed automatically: the identity check showed an age
  // under 16. Says so, and how to ask a person to review it. Answered, not
  // sent: the caller keeps it with the deactivation, so that it is not lost.
  async underMinimumAgeMail(
    email: string,
    name?: string | null,
  ): Promise<SendMailOptions> {
    const ctx = await this.delivery.contextFor(email);
    const rendered = EmailTemplates.underMinimumAge(ctx, nameOr(ctx, name));
    return { to: email, subject: rendered.subject, html: rendered.html };
  }

  // The requested data export can be downloaded.
  async sendDataExportReadyEmail(
    email: string,
    name: string | null | undefined,
    url: string,
  ) {
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(
      email,
      EmailTemplates.dataExportReady(ctx, nameOr(ctx, name), url),
    );
  }

  // The code that shows a company controls an address on its domain, in
  // the language of the person who applies. The code is never logged.
  async sendCompanyDomainCode(
    to: string,
    code: string,
    applicantEmail?: string | null,
  ) {
    const ctx = await this.delivery.contextFor(applicantEmail ?? to);
    await this.delivery.send(to, EmailTemplates.companyDomainCode(ctx, code));
  }

  // The decision on a company verification, in the person's language; the
  // text is the notice they also read in the app.
  async sendCompanyVerificationDecided(email: string, notice: Notice) {
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(
      email,
      EmailTemplates.companyDecided(
        ctx,
        notice.key === 'company_verified',
        renderNotice(ctx.locale, notice),
      ),
    );
  }
}
