import {
  AD_BUDGET_RAISE_MIN_CENTS,
  AD_TERMS_VERSION,
  type AdCampaignView,
  type AdCheckout,
  type AdInvoiceLink,
  type AdPaymentStatus,
  type AdSetLargerBudget,
  ErrorCode,
  type PayAdCampaignInput,
  type RaiseAdBudgetInput,
} from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Prisma } from '@prisma/client';
import type Stripe from 'stripe';
import type { AdBudgetRaise } from '../common/ads/ad-budget-raise.js';
import { AppException } from '../common/errors/app.exception.js';
import { assertPayerOfAge } from '../common/policies/payer-age.policy.js';
import { assertRealMoneyAllowed } from '../common/policies/test-account.policy.js';
import { utcDay } from '../common/promotions/promotion-pacing.js';
import { CryptoService } from '../common/services/crypto.service.js';
import {
  AD_CAMPAIGN_CHECKOUT,
  hasUnsettledAdDispute,
} from '../payments/ad-campaign-checkout.js';
import { PaymentEventsService } from '../payments/payment-events.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StripeService } from '../stripe/stripe.service.js';
import { StripeCheckoutService } from '../stripe/stripe-checkout.service.js';
import { StripeRefundsService } from '../stripe/stripe-refunds.service.js';
import {
  addressRefusal,
  type BilledCompany,
  billedCompany,
  billingAddress,
  invoiceTaxMention,
} from './ad-billing.js';
import {
  AD_CAMPAIGN_SELECT,
  type AdCampaignRow,
  advertisablePosts,
  campaignCostCents,
  problemsOf,
} from './ad-campaign-view.js';
import { AdCampaignsService } from './ad-campaigns.service.js';
import {
  adSetNotFound,
  campaignNotFound,
  campaignsOf,
  cancelOwn,
  holdDraft,
  holdRunning,
} from './ad-drafts.js';
import { AdRefundsService } from './ad-refunds.service.js';
import {
  assertAdSetBudget,
  assertCampaignCost,
  dayOf,
  raiseOf,
} from './ad-schedule.js';
import { AdsAccessService, type Advertiser } from './ads-access.service.js';

const MINUTE_MS = 60_000;

// How long a payment page stays open. The provider asks for 30 minutes at
// least, counted by its own clock.
const CHECKOUT_MINUTES = 35;

// How long a request may take to open its page. A payment without one after
// this was left by a request that stopped half-way.
const OPENING_MS = 5 * MINUTE_MS;

// A payment still open after this, longer than its page can be, is one whose
// notice never came.
const FORGOTTEN_MS = 2 * 60 * MINUTE_MS;

// Forgotten payments settled at a time.
const FORGOTTEN_BATCH = 100;

const inProgress = () =>
  AppException.Conflict(
    ErrorCode.AD_PAYMENT_IN_PROGRESS,
    'A payment of this campaign is being processed',
  );

const OPEN_PAYMENT_SELECT = {
  id: true,
  createdAt: true,
  customerId: true,
  checkoutSessionId: true,
} satisfies Prisma.AdCampaignPaymentSelect;

type OpenPayment = Prisma.AdCampaignPaymentGetPayload<{
  select: typeof OPEN_PAYMENT_SELECT;
}>;

const paymentDisputed = () =>
  AppException.Forbidden(
    ErrorCode.AD_PAYMENT_DISPUTED,
    'An earlier advertising payment is disputed',
  );

// What a payment is for: the campaign, held, and what of it is paid now.
type ToPay = {
  campaign: AdCampaignRow;
  budgetCents: number;
  // Only when it makes the budget of a paid campaign larger.
  budgetRaises?: AdBudgetRaise[];
  // When it was worked out: only once the campaign is held, which may take
  // long enough for another day to begin.
  now: Date;
};

// The payment of a campaign, in advance and for its whole budget plus VAT,
// and the one that makes the budget of a paid campaign larger. The server
// works the amount out from what is stored; the person only says where the
// company is, which terms they accept and, for the second, the budgets
// they want. A campaign has one
// payment page open at most: asking again closes the one before, and only
// once the provider says nobody can pay it any more. What happens once it is
// paid is in payments/ad-campaign-checkout.ts.
@Injectable()
export class AdPaymentsService {
  private readonly logger = new Logger(AdPaymentsService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AdsAccessService) private readonly access: AdsAccessService,
    @Inject(AdCampaignsService)
    private readonly campaigns: AdCampaignsService,
    @Inject(StripeService) private readonly stripe: StripeService,
    @Inject(StripeCheckoutService)
    private readonly stripeCheckout: StripeCheckoutService,
    @Inject(StripeRefundsService)
    private readonly stripeRefunds: StripeRefundsService,
    @Inject(AdRefundsService) private readonly refunds: AdRefundsService,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(PaymentEventsService)
    private readonly paymentEvents: PaymentEventsService,
  ) {}

  pay(
    who: Advertiser,
    campaignId: string,
    input: PayAdCampaignInput,
  ): Promise<AdCheckout> {
    return this.openPage(who, campaignId, input, (tx) =>
      this.wholeCampaign(tx, who, campaignId),
    );
  }

  // Only the budget of a paid campaign grows, never its days, and nothing of
  // it changes until this is paid.
  raiseBudget(
    who: Advertiser,
    campaignId: string,
    input: RaiseAdBudgetInput,
  ): Promise<AdCheckout> {
    return this.openPage(who, campaignId, input, (tx) =>
      this.largerBudget(tx, who, campaignId, input.adSets),
    );
  }

  private async openPage(
    who: Advertiser,
    campaignId: string,
    input: PayAdCampaignInput,
    toPay: (tx: Prisma.TransactionClient) => Promise<ToPay>,
  ): Promise<AdCheckout> {
    await this.access.assertMayWrite(who);
    if (input.termsVersion !== AD_TERMS_VERSION) {
      throw AppException.Conflict(
        ErrorCode.AD_TERMS_OUTDATED,
        'The advertising terms have changed',
        { version: AD_TERMS_VERSION },
      );
    }
    await assertRealMoneyAllowed(this.prisma, who.userId);
    await assertPayerOfAge(this.prisma, who.userId);
    if (await hasUnsettledAdDispute(this.prisma, who.userId)) {
      throw paymentDisputed();
    }
    await this.stripeCheckout.assertPaymentsEnabled();
    await this.assertOwn(who, campaignId);

    const company = await billedCompany(
      this.prisma,
      this.crypto,
      who.profileId,
    );
    const address = billingAddress(company.country, input.address);

    const closed = await this.closeOpenPayment(campaignId);
    if (closed === 'NOT_APPLIED') {
      // The person paid already, and will be given it back: they are told
      // before they pay again.
      throw AppException.Conflict(
        ErrorCode.AD_PAYMENT_NOT_APPLIED,
        'An earlier payment was taken but does not match the campaign',
      );
    }
    const { payment, campaign, budgetRaises } = await this.startPayment(
      who,
      address,
      toPay,
    );
    // The page is made once this is true, unless the provider refuses it.
    let asked = false;
    let sessionId: string | undefined;
    try {
      const customerId = await this.saveCustomer(
        who,
        payment.id,
        company,
        address,
      );
      asked = true;
      const session = await this.openCheckout(
        who,
        payment,
        campaign,
        company,
        invoiceTaxMention(address),
        customerId,
        !!budgetRaises,
      );
      sessionId = session.id;
      const { count } = await this.prisma.adCampaignPayment.updateMany({
        where: { id: payment.id, status: 'PENDING', checkoutSessionId: null },
        data: { checkoutSessionId: session.id },
      });
      // It was given up while its page was being made: nobody pays there.
      if (count === 0 || !session.url) throw inProgress();
      return { paymentId: payment.id, url: session.url };
    } catch (error) {
      // Nobody was given a page to pay on. Once it is sure that none is
      // open, the draft may change again; until then the payment stays open,
      // and asking again, or the hourly task, closes its page first.
      if (await this.hasNoPage(error, asked, sessionId)) {
        await this.markCancelled(payment.id);
      }
      throw addressRefusal(error);
    }
  }

  private async hasNoPage(
    error: unknown,
    asked: boolean,
    sessionId: string | undefined,
  ): Promise<boolean> {
    if (sessionId) {
      return this.stripeCheckout.expireCheckoutSession(sessionId).then(
        () => true,
        () => false,
      );
    }
    // Asked for and not answered, it may have been made. Refused, by us
    // before asking or by the provider, it was not.
    const refusal = (error as { type?: string } | null)?.type;
    return (
      !asked ||
      error instanceof AppException ||
      refusal === 'StripeInvalidRequestError'
    );
  }

  // The advertiser gives the open payment up, to change the draft. Like
  // reading and deleting, it asks only that the campaign is one's own.
  async giveUp(who: Advertiser, campaignId: string): Promise<AdCampaignView> {
    await this.assertOwn(who, campaignId);
    await this.closeOpenPayment(campaignId);
    return this.campaigns.get(who, campaignId);
  }

  // Ends a paid campaign and gives back what it did not spend. The refund is
  // tried at once; what fails is tried again later without the advertiser.
  // Asks only that the campaign is one's own, so that nobody who may no
  // longer advertise is left paying.
  async cancel(who: Advertiser, campaignId: string): Promise<AdCampaignView> {
    await this.prisma.$transaction((tx) => cancelOwn(tx, who, campaignId));
    // A larger budget may be being paid: nobody pays for what is over. One
    // paid already is given back with the rest, as its campaign did not take
    // it; a page that cannot be closed now expires by itself.
    await this.closeOpenPayment(campaignId).catch((error) =>
      this.logger.warn(
        `The open payment of campaign ${campaignId} was not closed`,
        error,
      ),
    );
    await this.refunds.refundCampaign(campaignId);
    return this.campaigns.get(who, campaignId);
  }

  // The document that corrects the invoice of a payment given back.
  async creditNote(
    who: Advertiser,
    campaignId: string,
    paymentId: string,
  ): Promise<AdInvoiceLink> {
    const { creditNoteId } = await this.paidPayment(who, campaignId, paymentId);
    if (!creditNoteId) {
      throw AppException.NotFound(
        ErrorCode.AD_INVOICE_NOT_READY,
        'The credit note is not ready yet',
      );
    }
    return { url: await this.stripeRefunds.getCreditNotePdf(creditNoteId) };
  }

  private async paidPayment(
    who: Advertiser,
    campaignId: string,
    paymentId: string,
  ) {
    const payment = await this.prisma.adCampaignPayment.findFirst({
      where: {
        id: paymentId,
        campaignId,
        campaign: campaignsOf(who),
        status: { in: ['PAID', 'NOT_APPLIED'] },
      },
      select: { checkoutSessionId: true, creditNoteId: true },
    });
    if (!payment?.checkoutSessionId) {
      throw AppException.NotFound(
        ErrorCode.AD_PAYMENT_NOT_FOUND,
        'No paid payment of this campaign has this id',
      );
    }
    return { ...payment, checkoutSessionId: payment.checkoutSessionId };
  }

  // The invoice of a payment, on the provider's page.
  async invoice(
    who: Advertiser,
    campaignId: string,
    paymentId: string,
  ): Promise<AdInvoiceLink> {
    const payment = await this.paidPayment(who, campaignId, paymentId);
    const { invoice } = await this.stripeCheckout.getCheckoutSession(
      payment.checkoutSessionId,
      { expand: ['invoice'] },
    );
    const url =
      typeof invoice === 'object' ? invoice?.hosted_invoice_url : undefined;
    if (!url) {
      throw AppException.NotFound(
        ErrorCode.AD_INVOICE_NOT_READY,
        'The invoice is not ready yet',
      );
    }
    return { url };
  }

  private async assertOwn(who: Advertiser, campaignId: string) {
    const campaign = await this.prisma.adCampaign.findFirst({
      where: { id: campaignId, ...campaignsOf(who) },
      select: { id: true },
    });
    if (!campaign) throw campaignNotFound();
  }

  // Closes the payment page left open, if there is one, so that nobody can
  // pay on it. One already paid is recorded instead, as its notice would.
  // Refused while another request is making it. Answers how the payment
  // ended, or null when none was open.
  private async closeOpenPayment(
    campaignId: string,
  ): Promise<AdPaymentStatus | null> {
    const open = await this.prisma.adCampaignPayment.findFirst({
      where: { campaignId, status: 'PENDING' },
      select: OPEN_PAYMENT_SELECT,
    });
    return open && this.settle(open);
  }

  private async settle(open: OpenPayment): Promise<AdPaymentStatus | null> {
    await this.expireAtProvider(open);
    await this.markCancelled(open.id);
    const settled = await this.prisma.adCampaignPayment.findUnique({
      where: { id: open.id },
      select: { status: true },
    });
    return settled?.status ?? null;
  }

  // Asks the provider about every payment left open: paid, it is recorded;
  // not paid, the draft may change again. It is what is left when a notice
  // never comes and the person does not come back.
  @Cron(CronExpression.EVERY_HOUR)
  async settleForgotten(): Promise<void> {
    const forgotten = await this.prisma.adCampaignPayment.findMany({
      where: {
        status: 'PENDING',
        createdAt: { lt: new Date(Date.now() - FORGOTTEN_MS) },
      },
      orderBy: { createdAt: 'desc' },
      take: FORGOTTEN_BATCH,
      select: OPEN_PAYMENT_SELECT,
    });
    for (const open of forgotten) {
      try {
        await this.settle(open);
      } catch (error) {
        this.logger.error(`Ad payment ${open.id} could not be settled`, error);
      }
    }
  }

  private async expireAtProvider(open: OpenPayment): Promise<void> {
    if (!open.checkoutSessionId) {
      if (Date.now() - open.createdAt.getTime() < OPENING_MS) {
        throw inProgress();
      }
      // A request stopped half-way: its page may have been made without
      // being written down.
      if (!open.customerId) return;
      const sessions = await this.stripeCheckout.listOpenCheckoutSessions(
        open.customerId,
      );
      for (const session of sessions) {
        if (session.metadata?.adPaymentId === open.id) {
          await this.stripeCheckout.expireCheckoutSession(session.id);
        }
      }
      return;
    }
    try {
      await this.stripeCheckout.expireCheckoutSession(open.checkoutSessionId);
    } catch (error) {
      // One the provider does not know is a page nobody can pay on.
      if ((error as { code?: string })?.code === 'resource_missing') {
        this.logger.warn(`The page of ad payment ${open.id} does not exist`);
        return;
      }
      // The provider refuses to close one that is not open: it was paid, or
      // it had expired.
      const session = await this.stripeCheckout.getCheckoutSession(
        open.checkoutSessionId,
      );
      if (session.status === 'complete') {
        if (session.payment_status !== 'paid') throw inProgress();
        await this.recordPaid(session);
        return;
      }
      if (session.status !== 'expired') throw error;
    }
  }

  // As its notice would, with what was refunded meanwhile.
  private async recordPaid(session: Stripe.Checkout.Session): Promise<void> {
    const paid = session.payment_intent;
    const charge =
      paid &&
      (await this.stripe.getChargeOfPayment(
        typeof paid === 'string' ? paid : paid.id,
      ));
    await this.paymentEvents.handleCheckoutSessionCompleted(
      session,
      charge ? charge.amount_refunded : 0,
    );
  }

  private async markCancelled(paymentId: string): Promise<void> {
    await this.prisma.adCampaignPayment.updateMany({
      where: { id: paymentId, status: 'PENDING' },
      data: { status: 'CANCELLED' },
    });
  }

  private async wholeCampaign(
    tx: Prisma.TransactionClient,
    who: Advertiser,
    campaignId: string,
  ): Promise<ToPay> {
    await holdDraft(tx, who, campaignId);
    const campaign = await this.readHeld(tx, who, campaignId);
    const now = new Date();
    const problems = problemsOf(
      campaign,
      await advertisablePosts(tx, who.profileId, [campaign]),
      now,
    );
    if (problems.length > 0) {
      throw AppException.Conflict(
        ErrorCode.AD_CAMPAIGN_NOT_READY,
        'The campaign is not ready to be paid',
        { problems },
      );
    }
    return {
      campaign,
      budgetCents: campaignCostCents(campaign.adSets),
      now,
    };
  }

  private async largerBudget(
    tx: Prisma.TransactionClient,
    who: Advertiser,
    campaignId: string,
    wanted: AdSetLargerBudget[],
  ): Promise<ToPay> {
    await holdRunning(tx, who, campaignId);
    const campaign = await this.readHeld(tx, who, campaignId);
    const now = new Date();
    if (campaign.disputedAt) throw paymentDisputed();
    const raises = wanted.map(({ id, budgetCents }) => {
      const adSet = campaign.adSets.find((one) => one.id === id);
      if (!adSet) throw adSetNotFound();
      if (adSet.endsOn < dayOf(now)) {
        throw AppException.Conflict(
          ErrorCode.AD_SET_ENDED,
          'The last day of the ad set has passed',
        );
      }
      if (budgetCents <= adSet.budgetCents) throw this.notRaised();
      assertAdSetBudget({ ...adSet, budgetCents });
      return raiseOf(adSet, budgetCents, now);
    });
    const budgetCents = raises.reduce((sum, one) => sum + one.costCents, 0);
    if (budgetCents < AD_BUDGET_RAISE_MIN_CENTS) throw this.notRaised();
    assertCampaignCost(campaignCostCents(campaign.adSets) + budgetCents);
    return {
      campaign,
      budgetCents,
      budgetRaises: raises.map(({ costCents: _, ...raise }) => raise),
      now,
    };
  }

  private notRaised() {
    return AppException.BadRequest(
      ErrorCode.AD_BUDGET_NOT_RAISED,
      'The new budget is not larger, or not by enough',
      {
        minCents: AD_BUDGET_RAISE_MIN_CENTS,
        minEuros: AD_BUDGET_RAISE_MIN_CENTS / 100,
      },
    );
  }

  private async readHeld(
    tx: Prisma.TransactionClient,
    who: Advertiser,
    campaignId: string,
  ): Promise<AdCampaignRow> {
    const campaign = await tx.adCampaign.findFirst({
      where: { id: campaignId, ...campaignsOf(who) },
      select: AD_CAMPAIGN_SELECT,
    });
    if (!campaign) throw campaignNotFound();
    return campaign;
  }

  // Writes the payment down with what it costs now. From here on, and until
  // it is closed, a draft does not change, nor is another payment opened.
  private startPayment(
    who: Advertiser,
    address: ReturnType<typeof billingAddress>,
    toPay: (tx: Prisma.TransactionClient) => Promise<ToPay>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const { campaign, budgetCents, budgetRaises, now } = await toPay(tx);
      const payment = await tx.adCampaignPayment.create({
        data: {
          campaignId: campaign.id,
          userId: who.userId,
          budgetCents,
          ...(budgetRaises && { budgetRaises }),
          billingCountry: address.country,
          billingPostalCode: address.postal_code || null,
          termsVersion: AD_TERMS_VERSION,
          termsAcceptedAt: now,
        },
        select: { id: true, budgetCents: true },
      });
      return { payment, campaign, budgetRaises };
    });
  }

  // The company as a customer of the provider: the one of the Profile's
  // last payment, brought up to date, or a new one.
  private async saveCustomer(
    who: Advertiser,
    paymentId: string,
    company: BilledCompany,
    address: ReturnType<typeof billingAddress>,
  ): Promise<string> {
    const [user, last] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({
        where: { id: who.userId },
        select: { email: true, locale: true },
      }),
      this.prisma.adCampaignPayment.findFirst({
        where: {
          userId: who.userId,
          customerId: { not: null },
          campaign: campaignsOf(who),
        },
        orderBy: { createdAt: 'desc' },
        select: { customerId: true },
      }),
    ]);
    const customerId = await this.stripeCheckout.saveCompanyCustomer({
      customerId: last?.customerId ?? null,
      name: company.legalName,
      email: user.email,
      locale: user.locale,
      address,
      euVatId: company.euVatId,
      metadata: { profileId: who.profileId, type: AD_CAMPAIGN_CHECKOUT },
    });
    await this.prisma.adCampaignPayment.updateMany({
      where: { id: paymentId },
      data: { customerId },
    });
    return customerId;
  }

  private openCheckout(
    who: Advertiser,
    payment: { id: string; budgetCents: number },
    campaign: AdCampaignRow,
    company: BilledCompany,
    taxMention: string | null,
    customerId: string,
    isRaise: boolean,
  ) {
    const days = campaign.adSets.flatMap(({ startsOn, endsOn }) => [
      startsOn.getTime(),
      endsOn.getTime(),
    ]);
    const [first, last] = [Math.min(...days), Math.max(...days)].map((day) =>
      utcDay(new Date(day)),
    );
    const what = `${campaign.name} (${first} – ${last})${
      isRaise ? ' – Ampliación de presupuesto / Larger budget' : ''
    }`;
    const metadata = {
      type: AD_CAMPAIGN_CHECKOUT,
      adPaymentId: payment.id,
      campaignId: campaign.id,
      userId: who.userId,
      adTermsVersion: AD_TERMS_VERSION,
    };
    const page = `${this.config.get<string>('FRONTEND_URL')}/creator/ads`;
    return this.stripeCheckout.createCheckoutSession(
      {
        mode: 'payment',
        // The VAT is worked out for the address saved on the customer, in
        // the country its verification proved: the page never replaces it,
        // so `customer_update` is left out on purpose.
        customer: customerId,
        automatic_tax: { enabled: true },
        ...this.stripe.cardOnlyPaymentMethods(),
        line_items: [
          {
            price_data: {
              currency: 'eur',
              product_data: {
                name: 'CircleSfera Ads',
                description: what,
              },
              unit_amount: payment.budgetCents,
              tax_behavior: 'exclusive',
            },
            quantity: 1,
          },
        ],
        invoice_creation: {
          enabled: true,
          invoice_data: {
            description: `CircleSfera Ads: ${what}`,
            metadata,
            rendering_options: { amount_tax_display: 'exclude_tax' },
            ...(company.invoiceField && {
              custom_fields: [company.invoiceField],
            }),
            ...(taxMention && { footer: taxMention }),
          },
        },
        expires_at: Math.floor(
          (Date.now() + CHECKOUT_MINUTES * MINUTE_MS) / 1000,
        ),
        success_url: `${page}?campaign=paid&id=${campaign.id}`,
        cancel_url: `${page}?campaign=unpaid&id=${campaign.id}`,
        metadata,
        payment_intent_data: { metadata },
      },
      { idempotencyKey: `ad-payment-${payment.id}` },
    );
  }
}
