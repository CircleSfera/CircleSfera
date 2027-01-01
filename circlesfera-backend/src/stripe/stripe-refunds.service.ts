import { Inject, Injectable, Logger } from '@nestjs/common';
import Stripe from 'stripe';
import { StripeService } from './stripe.service.js';
import { StripeCheckoutService } from './stripe-checkout.service.js';

// A payment already holds a refund made some other way (by hand in the
// provider's dashboard, for instance) than the one asked for: nothing is
// refunded, as what is left to give back is not known.
export class RefundedOutsideError extends Error {
  constructor(
    readonly paymentIntentId: string,
    readonly refundId: string,
    // Whether what stands refunded is the whole payment.
    readonly inFull = false,
  ) {
    super(
      `Payment ${paymentIntentId} already holds refund ${refundId}, made outside this flow`,
    );
    this.name = 'RefundedOutsideError';
  }
}

// A refund made with the credit note that corrects its invoice. Integer
// cents: the total is what the buyer gets back, its VAT included.
export interface CreditedRefund {
  creditNoteId: string;
  refundId: string;
  status: string | null;
  // Failed because the buyer disputed the payment, not refused by the bank.
  isStopped: boolean;
  totalCents: number;
  vatCents: number;
  currency: string;
}

function creditedRefund(note: Stripe.CreditNote): CreditedRefund {
  const [made] = note.refunds;
  if (!made) throw new Error(`Credit note ${note.id} has no refund`);
  const { refund } = made;
  return {
    creditNoteId: note.id,
    refundId: typeof refund === 'string' ? refund : refund.id,
    status: typeof refund === 'string' ? null : refund.status,
    isStopped:
      typeof refund !== 'string' &&
      refund.failure_reason === REFUND_STOPPED_BY_DISPUTE,
    totalCents: note.total,
    vatCents: note.total - (note.total_excluding_tax ?? note.subtotal),
    currency: note.currency,
  };
}

// What a refund of part of a subscription's payment gave back: the refund
// made or found (null when none was), and how much of what was asked stands
// refunded on the payment for that subscription, whatever the reason of the
// refunds that make it up, in cents.
export interface SubscriptionPaymentRefund {
  refund: Stripe.Refund | null;
  refundedCents: number;
}

// Why the provider fails a refund still pending on the bank when the buyer
// disputes its payment.
export const REFUND_STOPPED_BY_DISPUTE = 'charge_for_pending_refund_disputed';

// Giving money back at the provider, and what stands given back of a payment.
@Injectable()
export class StripeRefundsService {
  private readonly logger = new Logger(StripeRefundsService.name);

  constructor(
    @Inject(StripeService) private readonly provider: StripeService,
    @Inject(StripeCheckoutService)
    private readonly checkout: StripeCheckoutService,
  ) {}

  // Create a partial/full refund against the PaymentIntent of a Checkout Session.
  // Returns null when the session has no charge to refund. With `oncePer`, a
  // metadata key: a refund that stands on the payment (succeeded, or pending
  // on the bank) with the same value of that key is returned instead of a
  // second one, also after the provider has forgotten the idempotency key or
  // when it was asked with another amount; when none does but another refund
  // stands on the payment, nothing is refunded and RefundedOutsideError is
  // thrown, for staff to decide. One with that value that failed is returned
  // as it is, never made again, unless it failed because the buyer disputed the
  // payment: once the bank leaves the payment with us, it is owed again.
  async createRefundFromCheckoutSession(params: {
    checkoutSessionId: string;
    amountInCents: number;
    reason?: Stripe.RefundCreateParams.Reason;
    idempotencyKey: string;
    metadata?: Stripe.MetadataParam;
    oncePer?: string;
  }): Promise<Stripe.Refund | null> {
    if (params.amountInCents <= 0) {
      return null;
    }

    const session = await this.checkout.getCheckoutSession(
      params.checkoutSessionId,
      {
        expand: ['payment_intent'],
      },
    );

    const paymentIntent =
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : session.payment_intent?.id;

    if (!paymentIntent) {
      this.logger.warn(
        `Checkout session ${params.checkoutSessionId} has no payment_intent; skipping refund`,
      );
      return null;
    }

    const chargeable =
      typeof session.amount_total === 'number' ? session.amount_total : null;
    const amount =
      chargeable !== null
        ? Math.min(params.amountInCents, chargeable)
        : params.amountInCents;

    if (amount <= 0) {
      return null;
    }

    let { idempotencyKey } = params;
    const onceKey = params.oncePer;
    const onceValue = onceKey ? params.metadata?.[onceKey] : undefined;
    if (onceKey && onceValue !== undefined) {
      let outside: string | undefined;
      let failed: Stripe.Refund | undefined;
      let stopped: Stripe.Refund | undefined;
      let refundedCents = 0;
      for await (const earlier of this.provider.stripe.refunds.list({
        payment_intent: paymentIntent,
        limit: 100,
      })) {
        const own = earlier.metadata?.[onceKey] === String(onceValue);
        if (earlier.status === 'failed' || earlier.status === 'canceled') {
          if (own && earlier.failure_reason === REFUND_STOPPED_BY_DISPUTE) {
            stopped ??= earlier;
          } else if (own) {
            failed ??= earlier;
          }
          continue;
        }
        if (own) return earlier;
        outside ??= earlier.id;
        // One pending on the bank may still fail.
        if (earlier.status === 'succeeded') refundedCents += earlier.amount;
      }
      // A refund standing on the payment without the key (one made by hand
      // in the dashboard, for instance) gave back an amount nobody here
      // knows the reason of: refunding again could give back twice.
      if (outside) {
        throw new RefundedOutsideError(
          paymentIntent,
          outside,
          chargeable !== null && refundedCents >= chargeable,
        );
      }
      // It was asked for and the bank refused it. Another could be made
      // while staff give the money back some other way.
      if (failed) return failed;
      // The provider may still answer the key of the one that was stopped.
      if (stopped) idempotencyKey = `${idempotencyKey}-after-${stopped.id}`;
    }

    return this.provider.stripe.refunds.create(
      {
        payment_intent: paymentIntent,
        amount,
        reason: params.reason ?? 'requested_by_customer',
        metadata: params.metadata,
      },
      { idempotencyKey },
    );
  }

  // Gives back part of a payment that has an invoice, with the credit note
  // that corrects it: one call makes both, so neither is ever left without
  // the other. The amount is before tax; the provider works out the tax of
  // that part. With `oncePer`, a metadata key: the credit note already made
  // with the same value of it is returned instead of a second one, also after
  // the provider has forgotten the idempotency key. A refund on the payment
  // made some other way throws RefundedOutsideError, for staff to decide.
  // Throws too while the session has no invoice: it is made after paying.
  async refundWithCreditNote(params: {
    checkoutSessionId: string;
    amountBeforeTaxCents: number;
    memo: string;
    idempotencyKey: string;
    metadata: Record<string, string>;
    oncePer: string;
  }): Promise<CreditedRefund> {
    const session = await this.checkout.getCheckoutSession(
      params.checkoutSessionId,
      {
        expand: ['invoice'],
      },
    );
    const { invoice } = session;
    const paymentIntent =
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : session.payment_intent?.id;
    const line =
      typeof invoice === 'object' ? invoice?.lines.data[0] : undefined;
    if (!line || !invoice || typeof invoice === 'string' || !paymentIntent) {
      throw new Error(
        `Checkout session ${params.checkoutSessionId} has no invoice yet`,
      );
    }

    for await (const note of this.provider.stripe.creditNotes.list({
      invoice: invoice.id,
      limit: 100,
      expand: ['data.refunds.refund'],
    })) {
      const same =
        note.metadata?.[params.oncePer] === params.metadata[params.oncePer];
      if (!same || note.status === 'void') continue;
      const made = creditedRefund(note);
      // It gave nothing back: another may have, made since.
      if (made.status === 'failed' || made.status === 'canceled') {
        await this.assertNotRefunded(paymentIntent, session.amount_total);
      }
      return made;
    }
    await this.assertNotRefunded(paymentIntent, session.amount_total);

    const lines = [
      {
        type: 'invoice_line_item' as const,
        invoice_line_item: line.id,
        amount: params.amountBeforeTaxCents,
      },
    ];
    const { total } = await this.provider.stripe.creditNotes.preview({
      invoice: invoice.id,
      lines,
    });
    return creditedRefund(
      await this.provider.stripe.creditNotes.create(
        {
          invoice: invoice.id,
          lines,
          refund_amount: total,
          memo: params.memo,
          metadata: params.metadata,
          expand: ['refunds.refund'],
        },
        { idempotencyKey: params.idempotencyKey },
      ),
    );
  }

  private async assertNotRefunded(
    paymentIntent: string,
    chargedCents: number | null,
  ): Promise<void> {
    let outside: string | undefined;
    let refundedCents = 0;
    for await (const refund of this.provider.stripe.refunds.list({
      payment_intent: paymentIntent,
      limit: 100,
    })) {
      if (refund.status === 'failed' || refund.status === 'canceled') continue;
      outside ??= refund.id;
      // One pending on the bank may still fail.
      if (refund.status === 'succeeded') refundedCents += refund.amount;
    }
    if (outside) {
      throw new RefundedOutsideError(
        paymentIntent,
        outside,
        chargedCents !== null && refundedCents >= chargedCents,
      );
    }
  }

  // The credit note of a refund, as a document to download.
  async getCreditNotePdf(creditNoteId: string): Promise<string> {
    return (await this.provider.stripe.creditNotes.retrieve(creditNoteId)).pdf;
  }

  // Refunds part of a subscription's payment to the card it came from, so
  // that what stands refunded on it for that subscription comes to the
  // amount asked. Every refund made for the subscription (by its metadata)
  // counts, whatever its reason: the unused part of a period is paid back
  // once, whether a withdrawal or the end of an add-on in a plan asked first.
  // Never more than what is left of the payment after the refunds that stand
  // on it. A refund already made for the same reason and subscription that
  // still stands (succeeded, or pending on the bank) is returned instead of
  // refunding twice, so a retry refunds nothing more. A failed or cancelled
  // one gave nothing back: it is not counted, and the key names how many
  // failed, so the next try is a new refund rather than the answer of the
  // failed one. With `countSince`, every refund of the payment made since then
  // counts too, whoever made it.
  async refundSubscriptionPayment(params: {
    paymentIntentId: string;
    amountInCents: number;
    idempotencyKey: string;
    metadata: { reason: string; platformSubscriptionId: string };
    countSince?: Date;
  }): Promise<SubscriptionPaymentRefund> {
    if (params.amountInCents <= 0) return { refund: null, refundedCents: 0 };

    const refunds: Stripe.Refund[] = [];
    for await (const refund of this.provider.stripe.refunds.list({
      payment_intent: params.paymentIntentId,
      limit: 100,
    })) {
      refunds.push(refund);
    }
    const gaveNothing = (refund: Stripe.Refund) =>
      refund.status === 'failed' || refund.status === 'canceled';
    const forSubscription = (refund: Stripe.Refund) =>
      refund.metadata?.platformSubscriptionId ===
      params.metadata.platformSubscriptionId;
    const ours = (refund: Stripe.Refund) =>
      forSubscription(refund) &&
      refund.metadata?.reason === params.metadata.reason;
    const standing = refunds.filter((refund) => !gaveNothing(refund));
    const since = params.countSince?.getTime();
    const refundedBefore = standing
      .filter(
        (refund) =>
          forSubscription(refund) ||
          (since !== undefined && refund.created * 1000 >= since),
      )
      .reduce((sum, refund) => sum + refund.amount, 0);
    const earlier = standing.find(ours);
    if (earlier) return { refund: earlier, refundedCents: refundedBefore };
    const failedTries = refunds.filter(
      (refund) => gaveNothing(refund) && ours(refund),
    ).length;

    const payment = await this.provider.stripe.paymentIntents.retrieve(
      params.paymentIntentId,
    );
    const alreadyRefunded = standing.reduce(
      (sum, refund) => sum + refund.amount,
      0,
    );
    const amount = Math.min(
      params.amountInCents - refundedBefore,
      payment.amount_received - alreadyRefunded,
    );
    if (amount <= 0) return { refund: null, refundedCents: refundedBefore };

    const refund = await this.provider.stripe.refunds.create(
      {
        payment_intent: params.paymentIntentId,
        amount,
        reason: 'requested_by_customer',
        metadata: params.metadata,
      },
      { idempotencyKey: `${params.idempotencyKey}-${failedTries}` },
    );
    return { refund, refundedCents: refundedBefore + refund.amount };
  }

  // The notices of the refunds that failed or were cancelled since a moment,
  // sent or not: the provider keeps them for thirty days.
  async listFailedRefundEvents(since: Date): Promise<Stripe.Event[]> {
    const events: Stripe.Event[] = [];
    for await (const event of this.provider.stripe.events.list({
      types: ['refund.failed', 'refund.updated'],
      created: { gte: Math.floor(since.getTime() / 1000) },
      limit: 100,
    })) {
      if (
        event.type === 'refund.failed' ||
        (event.type === 'refund.updated' &&
          event.data.object.status === 'canceled')
      ) {
        events.push(event);
      }
    }
    return events;
  }

  // How much of a payment was given back or is on its way, and whether some
  // refund of it failed or was cancelled, which gave nothing.
  async getRefundsOf(
    paymentIntentId: string,
  ): Promise<{ refundedCents: number; someFailed: boolean }> {
    let refundedCents = 0;
    let someFailed = false;
    for await (const { status, amount } of this.provider.stripe.refunds.list({
      payment_intent: paymentIntentId,
      limit: 100,
    })) {
      if (status === 'failed' || status === 'canceled') someFailed = true;
      else refundedCents += amount;
    }
    return { refundedCents, someFailed };
  }

  async getRefund(refundId: string): Promise<Stripe.Refund> {
    return this.provider.stripe.refunds.retrieve(refundId);
  }
}
