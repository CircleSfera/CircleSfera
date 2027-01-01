import { Inject, Injectable } from '@nestjs/common';
import Stripe from 'stripe';
import { StripeService } from './stripe.service.js';

// The newest paid invoice of a subscription. Amounts are integer cents:
// `totalCents` is what the invoice came to (0 for a free one),
// `amountPaidCents` what was paid of it by a payment (not from the
// customer's balance or a credit), `paidCents` the part of it paid with
// `paymentIntentId` (what can be refunded on it).
export interface PaidSubscriptionInvoice {
  id: string;
  totalCents: number;
  amountPaidCents: number;
  paidCents: number;
  // The proration credit taken off inside the invoice (the unused part of an
  // earlier period, when the plan moved to another price), in cents. Zero
  // for an ordinary renewal; any other credit is not counted.
  creditCents: number;
  currency: string;
  periodStart: Date;
  periodEnd: Date;
  paymentIntentId: string | null;
}

// The subscriptions at the provider: read, ended, moved to another price, and
// what was paid for them.
@Injectable()
export class StripeSubscriptionsService {
  constructor(
    @Inject(StripeService) private readonly provider: StripeService,
  ) {}

  // Retrieve a Stripe Subscription object by ID.
  async getSubscription(subscriptionId: string): Promise<Stripe.Subscription> {
    return this.provider.stripe.subscriptions.retrieve(subscriptionId);
  }

  // A subscription with its latest invoice, to see whether a change waits
  // on a charge and the page to pay it.
  async getSubscriptionWithInvoice(
    subscriptionId: string,
  ): Promise<Stripe.Subscription> {
    return this.provider.stripe.subscriptions.retrieve(subscriptionId, {
      expand: ['latest_invoice'],
    });
  }

  // List all Subscriptions for a Customer (e.g. account-deletion cleanup).
  async listSubscriptionsForCustomer(
    customerId: string,
  ): Promise<Stripe.Subscription[]> {
    // Stripe returns at most 10 subscriptions per page by default — auto-
    // paginate so a customer with 10+ subscriptions doesn't leave some
    // active (and billing) after account-deletion cleanup.
    const subscriptions: Stripe.Subscription[] = [];
    for await (const subscription of this.provider.stripe.subscriptions.list({
      customer: customerId,
    })) {
      subscriptions.push(subscription);
    }
    return subscriptions;
  }

  async cancelSubscription(
    subscriptionId: string,
    atPeriodEnd = false,
  ): Promise<Stripe.Subscription> {
    if (atPeriodEnd) {
      return this.provider.stripe.subscriptions.update(subscriptionId, {
        cancel_at_period_end: true,
      });
    }
    return this.provider.stripe.subscriptions.cancel(subscriptionId);
  }

  // Ends a subscription now, after a withdrawal within 14 days: no credit
  // for the unused part (the refund pays it back) and no final invoice.
  // Ending one that has already ended is refused by the provider with an
  // invalid-request error.
  async endSubscriptionNow(
    subscriptionId: string,
  ): Promise<Stripe.Subscription> {
    return this.provider.stripe.subscriptions.cancel(subscriptionId, {
      prorate: false,
      invoice_now: false,
    });
  }

  // Ends a second plan a Profile paid for by mistake, marked first, so a
  // later try knows it was a duplicate and refunds it even after it ended.
  async endDuplicateSubscription(
    subscriptionId: string,
  ): Promise<Stripe.Subscription> {
    await this.provider.stripe.subscriptions.update(subscriptionId, {
      metadata: { duplicate_plan: 'true' },
    });
    return this.endSubscriptionNow(subscriptionId);
  }

  // The newest paid invoice of a subscription: what was paid, in cents, the
  // service period it paid for, and the payment it was paid with. Null when
  // the subscription has no paid invoice.
  async latestPaidInvoice(
    subscriptionId: string,
  ): Promise<PaidSubscriptionInvoice | null> {
    const invoices = await this.provider.stripe.invoices.list({
      subscription: subscriptionId,
      status: 'paid',
      limit: 1,
    });
    const invoice = invoices.data[0];
    if (!invoice) return null;
    return this.paidInvoiceOf(invoice);
  }

  // The paid invoices of a subscription, newest first, as latestPaidInvoice
  // describes each, up to `limit`.
  async paidInvoices(
    subscriptionId: string,
    limit = 24,
  ): Promise<PaidSubscriptionInvoice[]> {
    const paid: PaidSubscriptionInvoice[] = [];
    for await (const invoice of this.provider.stripe.invoices.list({
      subscription: subscriptionId,
      status: 'paid',
      limit: Math.min(limit, 100),
    })) {
      paid.push(await this.paidInvoiceOf(invoice));
      if (paid.length >= limit) break;
    }
    return paid;
  }

  private async paidInvoiceOf(
    invoice: Stripe.Invoice,
  ): Promise<PaidSubscriptionInvoice> {
    // The period the invoice paid for is that of its charged lines; the
    // invoice's own period_start/period_end describe the period before it.
    const lines = invoice.lines.data.filter(
      (line) => line.amount > 0 && line.period.end > line.period.start,
    );
    const periodStart = lines.length
      ? Math.min(...lines.map((line) => line.period.start))
      : invoice.period_start;
    const periodEnd = lines.length
      ? Math.max(...lines.map((line) => line.period.end))
      : invoice.period_end;

    let paymentIntentId: string | null = null;
    let paidCents = invoice.amount_paid;
    if (invoice.amount_paid > 0) {
      const payments = await this.provider.stripe.invoicePayments.list({
        invoice: invoice.id,
        status: 'paid',
      });
      const payment = payments.data.find((p) => p.payment.payment_intent);
      const intent = payment?.payment.payment_intent;
      paymentIntentId =
        (typeof intent === 'string' ? intent : intent?.id) ?? null;
      if (typeof payment?.amount_paid === 'number') {
        paidCents = Math.min(paidCents, payment.amount_paid);
      }
    }

    // Only a proration credit: the unused part of the earlier price.
    const creditCents = invoice.lines.data
      .filter(
        (line) =>
          line.amount < 0 &&
          (line.parent?.subscription_item_details?.proration === true ||
            line.parent?.invoice_item_details?.proration === true),
      )
      .reduce((sum, line) => sum - line.amount, 0);

    return {
      id: invoice.id,
      totalCents: invoice.total,
      amountPaidCents: invoice.amount_paid,
      paidCents,
      creditCents,
      currency: invoice.currency,
      periodStart: new Date(periodStart * 1000),
      periodEnd: new Date(periodEnd * 1000),
      paymentIntentId,
    };
  }

  // Voids the open invoices of a subscription, so none is collected after
  // it ended (a renewal that failed leaves one the provider keeps trying).
  // One already paid or voided meanwhile is left as it is.
  async voidOpenInvoices(subscriptionId: string): Promise<number> {
    const open: string[] = [];
    for await (const invoice of this.provider.stripe.invoices.list({
      subscription: subscriptionId,
      status: 'open',
      limit: 100,
    })) {
      open.push(invoice.id);
    }
    let voided = 0;
    for (const id of open) {
      try {
        await this.provider.stripe.invoices.voidInvoice(id);
        voided++;
      } catch (err) {
        if ((err as { type?: string })?.type !== 'StripeInvalidRequestError') {
          throw err;
        }
      }
    }
    return voided;
  }

  // Takes back a cancellation at the end of the period: the subscription
  // renews on its date again, and nothing is charged now.
  async resumeSubscription(
    subscriptionId: string,
  ): Promise<Stripe.Subscription> {
    return this.provider.stripe.subscriptions.update(subscriptionId, {
      cancel_at_period_end: false,
    });
  }

  // What moving a subscription to another price now would charge today: the
  // price of the new period less what is left of the one paid. Nothing is
  // changed. What is left always counts from now: the provider refuses a date
  // for it when the period starts again today.
  async previewSubscriptionPrice(params: {
    subscriptionId: string;
    itemId: string;
    priceId: string;
  }): Promise<number> {
    const invoice = await this.provider.stripe.invoices.createPreview({
      subscription: params.subscriptionId,
      subscription_details: {
        items: [{ id: params.itemId, price: params.priceId }],
        proration_behavior: 'always_invoice',
        billing_cycle_anchor: { type: 'now' },
      },
    });
    return invoice.amount_due;
  }

  // Gives a subscription another price from its next renewal: the period paid
  // stays as it is and nothing is invoiced now. Both prices are of the same
  // interval; with another one the provider would start a new period.
  async setNextSubscriptionPrice(params: {
    subscriptionId: string;
    itemId: string;
    priceId: string;
    metadata: Record<string, string>;
    idempotencyKey: string;
  }): Promise<Stripe.Subscription> {
    return this.provider.stripe.subscriptions.update(
      params.subscriptionId,
      {
        items: [{ id: params.itemId, price: params.priceId }],
        proration_behavior: 'none',
        metadata: params.metadata,
      },
      { idempotencyKey: params.idempotencyKey },
    );
  }

  // Moves a subscription to another price now (to the yearly one, or to a
  // higher-priced plan).
  // What is left of the period paid is credited, the new period starts
  // today and the difference is invoiced and charged at once. The change
  // applies only once that invoice is paid: while it is not, the
  // subscription keeps its price, `pending_update` is set, and the invoice
  // can be paid on its hosted page. What is left counts from now, as in
  // previewSubscriptionPrice.
  async switchSubscriptionPrice(params: {
    subscriptionId: string;
    itemId: string;
    priceId: string;
    metadata: Record<string, string>;
    idempotencyKey: string;
  }): Promise<Stripe.Subscription> {
    return this.provider.stripe.subscriptions.update(
      params.subscriptionId,
      {
        items: [{ id: params.itemId, price: params.priceId }],
        proration_behavior: 'always_invoice',
        billing_cycle_anchor: { type: 'now' },
        payment_behavior: 'pending_if_incomplete',
        metadata: params.metadata,
        expand: ['latest_invoice'],
      },
      { idempotencyKey: params.idempotencyKey },
    );
  }
}
