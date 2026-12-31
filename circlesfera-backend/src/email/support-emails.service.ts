import { Inject, Injectable } from '@nestjs/common';
import {
  DEFAULT_LOCALE,
  toSupportedLocale,
} from '../common/constants/locale.constants.js';
import { EmailDeliveryService } from './email-delivery.service.js';
import { type EmailContext, EmailTemplates } from './email-templates.js';

// The emails of a request to support, of an account or of someone with none.
@Injectable()
export class SupportEmailsService {
  constructor(
    @Inject(EmailDeliveryService)
    private readonly delivery: EmailDeliveryService,
  ) {}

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
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(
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
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(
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
      frontendUrl: this.delivery.frontendUrl(),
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
    await this.delivery.send(
      email,
      EmailTemplates.supportGuestReceived(ctx, reference),
    );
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
    await this.delivery.send(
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
    await this.delivery.send(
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
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(
      email,
      EmailTemplates.supportUnmatched(ctx, `${ctx.frontendUrl}/support`),
    );
  }
}
