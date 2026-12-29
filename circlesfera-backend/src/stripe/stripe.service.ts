import { ErrorCode } from '@circlesfera/shared';
import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  type OnModuleInit,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { AppException } from '../common/errors/app.exception.js';
import { SYSTEM_SETTING_KEYS } from '../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../system-settings/system-settings.service.js';
import { usableWebhookSecret } from './stripe-webhook-secrets.js';

// A Stripe Payment Method Configuration id (pmc_...).
const PAYMENT_METHOD_CONFIGURATION = /^pmc_[A-Za-z0-9]+$/;
// A restricted key of the payment provider, and the mode of any key.
const RESTRICTED_KEY = /^rk_(?:live|test)_/;
const keyMode = (key: string) => /^(?:sk|rk)_(live|test)_/.exec(key)?.[1];

// The API version every request names: the one the installed library is
// typed for, so moving the library to a new version fails the type check
// until this moves with it.
const STRIPE_API_VERSION: Stripe.LatestApiVersion = '2026-12-16.endive';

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

@Injectable()
export class StripeService implements OnModuleInit {
  public readonly stripe: Stripe;
  // Reads identity verifications with the date of birth read from the
  // document. The provider gives that date only to a restricted key with
  // the "Identity Verification Results" and "Recent Detailed Verification
  // Results" read permissions, and only when it is asked for by name: never
  // to the secret key. It is STRIPE_IDENTITY_KEY, or the main key when that
  // is itself restricted; null when there is none, and then no date of
  // birth is read and nobody can be shown to be a payer 18 or older.
  private readonly identityReader: Stripe | null;
  private readonly logger = new Logger(StripeService.name);

  constructor(
    @Inject(ConfigService) private configService: ConfigService,
    // Read on every new checkout: staff can pause new payments.
    @Optional()
    @Inject(SystemSettingsService)
    private readonly systemSettings?: SystemSettingsService,
  ) {
    const secretKey = this.configService.get<string>('STRIPE_SECRET_KEY') || '';
    const options: Stripe.StripeConfig = {
      apiVersion: STRIPE_API_VERSION,
      timeout: 20_000,
      maxNetworkRetries: 2,
    };
    this.stripe = new Stripe(secretKey, options);
    const identityKey = this.identityKey();
    this.identityReader = identityKey
      ? identityKey === secretKey
        ? this.stripe
        : new Stripe(identityKey, options)
      : null;
  }

  // The restricted key that reads dates of birth: STRIPE_IDENTITY_KEY when
  // it is one, of the same mode (test or live) as the main key; otherwise
  // the main key when it is restricted.
  private identityKey(): string | undefined {
    const secretKey = this.configService.get<string>('STRIPE_SECRET_KEY') || '';
    const identityKey =
      this.configService.get<string>('STRIPE_IDENTITY_KEY')?.trim() || '';
    if (
      RESTRICTED_KEY.test(identityKey) &&
      keyMode(identityKey) === keyMode(secretKey)
    ) {
      return identityKey;
    }
    return RESTRICTED_KEY.test(secretKey) ? secretKey : undefined;
  }

  // Validate that required Stripe keys are present on startup.
  onModuleInit() {
    const isProd = this.configService.get('NODE_ENV') === 'production';
    const secretKey = this.configService.get<string>('STRIPE_SECRET_KEY');
    const webhookSecret = this.configService.get<string>(
      'STRIPE_WEBHOOK_SECRET',
    );

    if (isProd) {
      if (
        !secretKey ||
        secretKey.includes('CHANGE_ME') ||
        secretKey.includes('dummy')
      ) {
        throw new Error(
          'SECURITY ALERT: STRIPE_SECRET_KEY is missing or placeholder in production.',
        );
      }
      if (
        !webhookSecret ||
        webhookSecret.includes('CHANGE_ME') ||
        webhookSecret.includes('dummy')
      ) {
        throw new Error(
          'SECURITY ALERT: STRIPE_WEBHOOK_SECRET is missing or placeholder in production.',
        );
      }
    }

    if (isProd && !this.cardOnlyConfigurationId()) {
      throw new Error(
        'STRIPE_PAYMENT_METHOD_CONFIGURATION (pmc_...) is missing or invalid in production.',
      );
    }

    if (!secretKey || secretKey.includes('dummy')) {
      this.logger.warn(
        'Stripe is running in SIMULATOR mode — no real charges will be processed.',
      );
    } else if (!this.identityKey()) {
      // Said, not refused: everything else works without it.
      this.logger.warn(
        'STRIPE_IDENTITY_KEY is not a restricted key of the same mode as STRIPE_SECRET_KEY: dates of birth are not read from identity documents (someone 18 or older pays by the date given at sign-up).',
      );
    }
  }

  // Checkout parameters that limit a one-off payment on CircleSfera's own
  // account (a promotion) to the payment methods of the card-only Payment
  // Method Configuration set in the Stripe Dashboard.
  // Production refuses to start without it; elsewhere Checkout falls back to
  // the methods enabled in the Dashboard.
  cardOnlyPaymentMethods(): Pick<
    Stripe.Checkout.SessionCreateParams,
    'payment_method_configuration'
  > {
    const id = this.cardOnlyConfigurationId();
    return id ? { payment_method_configuration: id } : {};
  }

  private cardOnlyConfigurationId(): string | undefined {
    const id = this.configService
      .get<string>('STRIPE_PAYMENT_METHOD_CONFIGURATION')
      ?.trim();
    return id && PAYMENT_METHOD_CONFIGURATION.test(id) ? id : undefined;
  }

  async createCheckoutSession(
    params: Stripe.Checkout.SessionCreateParams,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Checkout.Session> {
    // Every new payment starts here, so pausing payments stops them all:
    // plans, promotions and advertising campaigns.
    await this.assertPaymentsEnabled();
    return this.stripe.checkout.sessions.create(params, options);
  }

  // Refuses a new payment while staff have paused payments. A flow that asks
  // Stripe something before its checkout (a customer to create) calls it
  // first, so a paused payment never reaches Stripe at all.
  async assertPaymentsEnabled(): Promise<void> {
    if (
      this.systemSettings &&
      !(await this.systemSettings.isEnabled(
        SYSTEM_SETTING_KEYS.PAYMENTS_ENABLED,
      ))
    ) {
      throw new AppException(
        ErrorCode.PAYMENTS_PAUSED,
        HttpStatus.SERVICE_UNAVAILABLE,
        'Payments are paused for now.',
      );
    }
  }

  // Retrieve a Checkout Session (optionally expanded).
  // Note: promotions store the Checkout Session ID in `stripePaymentIntentId`.
  async getCheckoutSession(
    sessionId: string,
    params?: Stripe.Checkout.SessionRetrieveParams,
  ): Promise<Stripe.Checkout.Session> {
    return this.stripe.checkout.sessions.retrieve(sessionId, params);
  }

  // Expire an open Checkout Session (e.g. unpaid PENDING promotion cancelled).
  async expireCheckoutSession(
    sessionId: string,
  ): Promise<Stripe.Checkout.Session> {
    return this.stripe.checkout.sessions.expire(sessionId);
  }

  // The Checkout Sessions of a customer still open to pay.
  async listOpenCheckoutSessions(
    customerId: string,
  ): Promise<Stripe.Checkout.Session[]> {
    const sessions: Stripe.Checkout.Session[] = [];
    for await (const session of this.stripe.checkout.sessions.list({
      customer: customerId,
      status: 'open',
      limit: 100,
    })) {
      sessions.push(session);
    }
    return sessions;
  }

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

    const session = await this.getCheckoutSession(params.checkoutSessionId, {
      expand: ['payment_intent'],
    });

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
      for await (const earlier of this.stripe.refunds.list({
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

    return this.stripe.refunds.create(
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
    const session = await this.getCheckoutSession(params.checkoutSessionId, {
      expand: ['invoice'],
    });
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

    for await (const note of this.stripe.creditNotes.list({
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
    const { total } = await this.stripe.creditNotes.preview({
      invoice: invoice.id,
      lines,
    });
    return creditedRefund(
      await this.stripe.creditNotes.create(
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
    for await (const refund of this.stripe.refunds.list({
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
    return (await this.stripe.creditNotes.retrieve(creditNoteId)).pdf;
  }

  async createCustomer(
    email: string,
    name?: string,
    options?: Stripe.RequestOptions,
  ): Promise<Stripe.Customer> {
    return this.stripe.customers.create({ email, name }, options);
  }

  // A company as a customer, made or brought up to date before each of its
  // payments: its invoices carry this name, address and VAT number. An
  // address the VAT cannot be worked out for is refused by the provider
  // (customer_tax_location_invalid). Only `euVatId` stays among its tax
  // numbers, or none: the provider takes the VAT off for any it holds.
  async saveCompanyCustomer(params: {
    customerId: string | null;
    name: string;
    email: string;
    locale: string;
    address: Stripe.AddressParam;
    euVatId: string | null;
    metadata: Stripe.MetadataParam;
  }): Promise<string> {
    const details = {
      name: params.name,
      email: params.email,
      address: params.address,
      preferred_locales: [params.locale],
      metadata: params.metadata,
      tax: { validate_location: 'immediately' as const },
    };
    const { id } =
      (params.customerId &&
        (await this.updateHeldCustomer(params.customerId, details))) ||
      (await this.stripe.customers.create(details));

    let held = false;
    for await (const taxId of this.stripe.customers.listTaxIds(id, {
      limit: 100,
    })) {
      if (taxId.type === 'eu_vat' && taxId.value === params.euVatId) {
        held = true;
      } else {
        await this.stripe.customers.deleteTaxId(id, taxId.id);
      }
    }
    if (params.euVatId && !held) {
      await this.stripe.customers.createTaxId(id, {
        type: 'eu_vat',
        value: params.euVatId,
      });
    }
    return id;
  }

  // Null when the provider no longer holds the customer.
  private async updateHeldCustomer(
    customerId: string,
    details: Stripe.CustomerUpdateParams,
  ): Promise<Stripe.Customer | null> {
    try {
      return await this.stripe.customers.update(customerId, details);
    } catch (error) {
      if ((error as { code?: string })?.code === 'resource_missing') {
        return null;
      }
      throw error;
    }
  }

  async createPortalSession(
    customerId: string,
    returnUrl: string,
  ): Promise<Stripe.BillingPortal.Session> {
    return this.stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: returnUrl,
    });
  }

  // Verify and construct a Stripe webhook event from a raw body + signature.
  constructEvent(payload: Buffer, sig: string): any {
    const secret = usableWebhookSecret(
      this.configService.get<string>('STRIPE_WEBHOOK_SECRET'),
    );
    if (!secret) {
      throw new Error('STRIPE_WEBHOOK_SECRET is not configured');
    }
    return this.stripe.webhooks.constructEvent(payload, sig, secret);
  }

  // The charge a payment made, with what was refunded of it so far.
  async getChargeOfPayment(
    paymentIntentId: string,
  ): Promise<Stripe.Charge | null> {
    const { latest_charge } = await this.stripe.paymentIntents.retrieve(
      paymentIntentId,
      { expand: ['latest_charge'] },
    );
    return typeof latest_charge === 'object' ? latest_charge : null;
  }

  // The customer a charge was made to, when it has one.
  async getChargeCustomerId(chargeId: string): Promise<string | undefined> {
    const { customer } = await this.stripe.charges.retrieve(chargeId);
    return (
      (typeof customer === 'string' ? customer : customer?.id) ?? undefined
    );
  }

  // Retrieve a Stripe Subscription object by ID.
  async getSubscription(subscriptionId: string): Promise<Stripe.Subscription> {
    return this.stripe.subscriptions.retrieve(subscriptionId);
  }

  // A subscription with its latest invoice, to see whether a change waits
  // on a charge and the page to pay it.
  async getSubscriptionWithInvoice(
    subscriptionId: string,
  ): Promise<Stripe.Subscription> {
    return this.stripe.subscriptions.retrieve(subscriptionId, {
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
    for await (const subscription of this.stripe.subscriptions.list({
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
      return this.stripe.subscriptions.update(subscriptionId, {
        cancel_at_period_end: true,
      });
    }
    return this.stripe.subscriptions.cancel(subscriptionId);
  }

  // Ends a subscription now, after a withdrawal within 14 days: no credit
  // for the unused part (the refund pays it back) and no final invoice.
  // Ending one that has already ended is refused by the provider with an
  // invalid-request error.
  async endSubscriptionNow(
    subscriptionId: string,
  ): Promise<Stripe.Subscription> {
    return this.stripe.subscriptions.cancel(subscriptionId, {
      prorate: false,
      invoice_now: false,
    });
  }

  // Ends a second plan a Profile paid for by mistake, marked first, so a
  // later try knows it was a duplicate and refunds it even after it ended.
  async endDuplicateSubscription(
    subscriptionId: string,
  ): Promise<Stripe.Subscription> {
    await this.stripe.subscriptions.update(subscriptionId, {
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
    const invoices = await this.stripe.invoices.list({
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
    for await (const invoice of this.stripe.invoices.list({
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
      const payments = await this.stripe.invoicePayments.list({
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
    for await (const refund of this.stripe.refunds.list({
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

    const payment = await this.stripe.paymentIntents.retrieve(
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

    const refund = await this.stripe.refunds.create(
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

  // Voids the open invoices of a subscription, so none is collected after
  // it ended (a renewal that failed leaves one the provider keeps trying).
  // One already paid or voided meanwhile is left as it is.
  async voidOpenInvoices(subscriptionId: string): Promise<number> {
    const open: string[] = [];
    for await (const invoice of this.stripe.invoices.list({
      subscription: subscriptionId,
      status: 'open',
      limit: 100,
    })) {
      open.push(invoice.id);
    }
    let voided = 0;
    for (const id of open) {
      try {
        await this.stripe.invoices.voidInvoice(id);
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
    return this.stripe.subscriptions.update(subscriptionId, {
      cancel_at_period_end: false,
    });
  }

  // What moving a subscription to another price now would charge today: the
  // price of the new period less what is left of the one paid. Nothing is
  // changed.
  async previewSubscriptionPrice(params: {
    subscriptionId: string;
    itemId: string;
    priceId: string;
    // From when what is left of the period counts, in seconds.
    prorationDate: number;
  }): Promise<number> {
    const invoice = await this.stripe.invoices.createPreview({
      subscription: params.subscriptionId,
      subscription_details: {
        items: [{ id: params.itemId, price: params.priceId }],
        proration_behavior: 'always_invoice',
        proration_date: params.prorationDate,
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
    return this.stripe.subscriptions.update(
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
  // can be paid on its hosted page.
  async switchSubscriptionPrice(params: {
    subscriptionId: string;
    itemId: string;
    priceId: string;
    metadata: Record<string, string>;
    idempotencyKey: string;
    // From when what is left of the period counts, in seconds: that of the
    // amount shown, so the same is charged. Now, when not given.
    prorationDate?: number;
  }): Promise<Stripe.Subscription> {
    return this.stripe.subscriptions.update(
      params.subscriptionId,
      {
        items: [{ id: params.itemId, price: params.priceId }],
        proration_behavior: 'always_invoice',
        ...(params.prorationDate && { proration_date: params.prorationDate }),
        billing_cycle_anchor: { type: 'now' },
        payment_behavior: 'pending_if_incomplete',
        metadata: params.metadata,
        expand: ['latest_invoice'],
      },
      { idempotencyKey: params.idempotencyKey },
    );
  }

  // The events of the platform created in a window that the provider has
  // not delivered to every destination yet.
  async listUndeliveredEvents(window: {
    from: Date;
    to: Date;
  }): Promise<{ id: string; type: string }[]> {
    const events = await this.stripe.events.list({
      delivery_success: false,
      created: {
        gte: Math.floor(window.from.getTime() / 1000),
        lte: Math.floor(window.to.getTime() / 1000),
      },
      limit: 100,
    });
    return events.data.map(({ id, type }) => ({ id, type }));
  }

  // The notices of the refunds that failed or were cancelled since a moment,
  // sent or not: the provider keeps them for thirty days.
  async listFailedRefundEvents(since: Date): Promise<Stripe.Event[]> {
    const events: Stripe.Event[] = [];
    for await (const event of this.stripe.events.list({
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
    for await (const { status, amount } of this.stripe.refunds.list({
      payment_intent: paymentIntentId,
      limit: 100,
    })) {
      if (status === 'failed' || status === 'canceled') someFailed = true;
      else refundedCents += amount;
    }
    return { refundedCents, someFailed };
  }

  async getRefund(refundId: string): Promise<Stripe.Refund> {
    return this.stripe.refunds.retrieve(refundId);
  }

  // Stripe Identity Methods

  // Create an Identity Verification Session.
  async createIdentityVerificationSession(
    userId: string,
    returnUrl: string,
  ): Promise<Stripe.Identity.VerificationSession> {
    return this.stripe.identity.verificationSessions.create({
      type: 'document',
      metadata: {
        userId,
      },
      options: {
        document: {
          require_live_capture: true,
          require_matching_selfie: true,
        },
      },
      return_url: returnUrl,
    });
  }

  // Retrieve an Identity Verification Session.
  async getIdentityVerificationSession(
    sessionId: string,
  ): Promise<Stripe.Identity.VerificationSession> {
    // The date of birth only with a restricted key: the secret key is
    // refused when it asks for it.
    if (this.identityReader) {
      return this.identityReader.identity.verificationSessions.retrieve(
        sessionId,
        { expand: ['verified_outputs', 'verified_outputs.dob'] },
      );
    }
    return this.stripe.identity.verificationSessions.retrieve(sessionId, {
      expand: ['verified_outputs'],
    });
  }
}

// Whether the provider answered a request with an error (its response
// carries a status), as opposed to a request whose outcome is not known (the
// connection failed). An answered error is kept under its idempotency key,
// so the same request with the same key gets the same error again.
export function isProviderErrorResponse(error: unknown): boolean {
  const e = error as { type?: unknown; statusCode?: unknown } | null;
  return (
    typeof e?.statusCode === 'number' &&
    typeof e.type === 'string' &&
    e.type.startsWith('Stripe') &&
    e.type !== 'StripeConnectionError'
  );
}

export type StripeFailureClass = 'transient' | 'permanent';

// Classifies a Stripe SDK error by retryability. Nothing in this
// codebase previously distinguished a permanent failure (bad card, invalid
// request, bad API key -- will fail identically on retry) from a transient
// one (network blip, Stripe-side outage, rate limit -- worth retrying).
// Exported so callers can log/branch on it without duplicating the
// Stripe.errors class list. Note this classifies the SDK call itself;
// Stripe's own webhook redelivery (a notice answered 5xx is sent again for
// up to three days) provides retry for the webhook path independent of this.
export function classifyStripeError(error: unknown): StripeFailureClass {
  if (!(error instanceof Stripe.errors.StripeError)) {
    return 'transient'; // Network/timeout/unknown -- assume worth retrying.
  }
  if (
    error instanceof Stripe.errors.StripeConnectionError ||
    error instanceof Stripe.errors.StripeAPIError ||
    error instanceof Stripe.errors.StripeRateLimitError
  ) {
    return 'transient';
  }
  // StripeCardError, StripeInvalidRequestError, StripeAuthenticationError,
  // StripePermissionError, StripeIdempotencyError,
  // StripeSignatureVerificationError -- all indicate a request that will
  // fail the same way if simply retried unchanged.
  return 'permanent';
}
