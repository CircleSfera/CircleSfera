import { Inject, Injectable } from '@nestjs/common';
import { EmailDeliveryService } from './email-delivery.service.js';
import {
  type EmailContext,
  EmailTemplates,
  type RenderedEmail,
} from './email-templates.js';
import { NewsletterUnsubscribe } from './newsletter-unsubscribe.js';
import type { NewsletterCopy } from './outgoing-email.js';
import { WaitlistInvitation, WaitlistLeave } from './waitlist-leave.js';

// The emails of a list anyone may leave from the email itself: the Waitlist and
// the newsletter.
@Injectable()
export class ListEmailsService {
  constructor(
    @Inject(EmailDeliveryService)
    private readonly delivery: EmailDeliveryService,
    @Inject(NewsletterUnsubscribe)
    private readonly newsletterUnsubscribe: NewsletterUnsubscribe,
    @Inject(WaitlistLeave) private readonly waitlistLeave: WaitlistLeave,
    @Inject(WaitlistInvitation)
    private readonly waitlistInvitation: WaitlistInvitation,
  ) {}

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
    const signUpUrl = `${this.delivery.frontendUrl()}/accounts/signup?token=${token}`;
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
    const frontendUrl = this.delivery.frontendUrl();
    const token = encodeURIComponent(this.waitlistLeave.tokenForEmail(email));
    await this.delivery.send(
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
    const ctx = await this.delivery.contextFor(email);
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
    if (!copy) return this.delivery.send(email, written);
    await this.delivery.queueMail(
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
}
