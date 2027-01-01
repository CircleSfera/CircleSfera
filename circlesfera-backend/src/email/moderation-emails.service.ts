import { Inject, Injectable } from '@nestjs/common';
import type { AdAfterAppeal } from '../notifications/notice-copy.js';
import { nameOr } from './email-copy.js';
import { EmailDeliveryService } from './email-delivery.service.js';
import { type EmailContext, EmailTemplates } from './email-templates.js';

// The emails about what was reported, removed or closed, and its appeals.
@Injectable()
export class ModerationEmailsService {
  constructor(
    @Inject(EmailDeliveryService)
    private readonly delivery: EmailDeliveryService,
  ) {}

  // A notice of illegal content: the receipt, in the notifier's language.
  async sendNoticeReceivedEmail(
    email: string,
    locale: EmailContext['locale'],
    url: string,
    ref: string,
  ) {
    await this.delivery.send(
      email,
      EmailTemplates.noticeReceived(
        { locale, frontendUrl: this.delivery.frontendUrl() },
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
    await this.delivery.send(
      email,
      EmailTemplates.noticeDecided(
        { locale, frontendUrl: this.delivery.frontendUrl() },
        url,
        actioned,
        reasons,
      ),
    );
  }

  // The account was suspended by staff.
  async sendAccountBannedEmail(email: string, name?: string | null) {
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(
      email,
      EmailTemplates.accountBanned(ctx, nameOr(ctx, name)),
    );
  }

  // Staff removed one of the account's posts.
  async sendPostRemovedEmail(
    email: string,
    name: string | null | undefined,
    reason?: string,
  ) {
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(
      email,
      EmailTemplates.postRemoved(ctx, nameOr(ctx, name), reason),
    );
  }

  // Staff removed several of the account's posts at once: one notice.
  async sendPostsRemovedEmail(
    email: string,
    name: string | null | undefined,
    count: number,
  ) {
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(
      email,
      EmailTemplates.postsRemoved(ctx, nameOr(ctx, name), count),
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
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(
      email,
      EmailTemplates.appealDecision(
        ctx,
        nameOr(ctx, name),
        approved,
        notes,
        adNext,
      ),
    );
  }
}
