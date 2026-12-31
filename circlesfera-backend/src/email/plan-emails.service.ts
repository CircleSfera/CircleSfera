import { Inject, Injectable } from '@nestjs/common';
import { EmailDeliveryService } from './email-delivery.service.js';
import {
  EmailTemplates,
  type PlanChangeComing,
  type PlanChanged,
} from './email-templates.js';

// The emails about a plan: its receipts, its changes and its end.
@Injectable()
export class PlanEmailsService {
  constructor(
    @Inject(EmailDeliveryService)
    private readonly delivery: EmailDeliveryService,
  ) {}

  // Receipt for a platform subscription.
  async sendSubscriptionReceipt(
    email: string,
    planName: string,
    amount: string,
  ) {
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(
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
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(
      email,
      EmailTemplates.planCancelled(ctx, planName, username, endsAt),
    );
  }

  // The plan is a higher-priced one from today.
  async sendPlanChangedEmail(email: string, change: PlanChanged) {
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(email, EmailTemplates.planChanged(ctx, change));
  }

  // A lower-priced plan comes at the next renewal.
  async sendPlanChangeComingEmail(email: string, change: PlanChangeComing) {
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(
      email,
      EmailTemplates.planChangeComing(ctx, change),
    );
  }

  async sendPlanResumedEmail(
    email: string,
    planName: string,
    username: string,
    renewsAt: Date,
    // The lower-priced plan that comes that day, when one does.
    nextPlanName?: string,
  ) {
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(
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
    const ctx = await this.delivery.contextFor(email);
    await this.delivery.send(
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
}
