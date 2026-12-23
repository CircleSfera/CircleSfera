import {
  AD_TERMS_VERSION,
  type AdCampaignView,
  type AdCheckout,
  type AdInvoiceLink,
  ErrorCode,
  type PayAdCampaignInput,
} from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../common/errors/app.exception.js';
import { assertPayerOfAge } from '../common/policies/payer-age.policy.js';
import { assertRealMoneyAllowed } from '../common/policies/test-account.policy.js';
import { utcDay } from '../common/promotions/promotion-pacing.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { AD_CAMPAIGN_CHECKOUT } from '../payments/ad-campaign-checkout.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StripeService } from '../stripe/stripe.service.js';
import {
  addressRefusal,
  type BilledCompany,
  billedCompany,
  billingAddress,
} from './ad-billing.js';
import {
  AD_CAMPAIGN_SELECT,
  type AdCampaignRow,
  advertisablePosts,
  campaignCostCents,
  problemsOf,
} from './ad-campaign-view.js';
import { AdCampaignsService } from './ad-campaigns.service.js';
import { campaignNotFound, campaignsOf, holdDraft } from './ad-drafts.js';
import { AdsAccessService, type Advertiser } from './ads-access.service.js';

const MINUTE_MS = 60_000;

// How long a payment page stays open. The provider asks for 30 minutes at
// least, counted by its own clock.
const CHECKOUT_MINUTES = 35;

// How long a request may take to open its page. A payment without one after
// this was left by a request that stopped half-way.
const OPENING_MS = 5 * MINUTE_MS;

// Disputes that no longer stop the advertiser from buying: won, or only an
// inquiry of the bank. One lost leaves what was shown unpaid.
const SETTLED_DISPUTES = [
  'won',
  'warning_needs_response',
  'warning_under_review',
  'warning_closed',
];

const inProgress = () =>
  AppException.Conflict(
    ErrorCode.AD_PAYMENT_IN_PROGRESS,
    'A payment of this campaign is being processed',
  );

type OpenPayment = {
  id: string;
  createdAt: Date;
  customerId: string | null;
  checkoutSessionId: string | null;
};

// The payment of a campaign, in advance and for its whole budget plus VAT.
// The server works the amount out from what is stored; the person only says
// where the company is and which terms they accept. A campaign has one
// payment page open at most: asking again closes the one before, and only
// once the provider says nobody can pay it any more. What happens once it is
// paid is in payments/ad-campaign-checkout.ts.
@Injectable()
export class AdPaymentsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AdsAccessService) private readonly access: AdsAccessService,
    @Inject(AdCampaignsService)
    private readonly campaigns: AdCampaignsService,
    @Inject(StripeService) private readonly stripe: StripeService,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  async pay(
    who: Advertiser,
    campaignId: string,
    input: PayAdCampaignInput,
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
    await this.assertNothingDisputed(who.userId);
    await this.stripe.assertPaymentsEnabled();
    await this.assertOwn(who, campaignId);

    const company = await billedCompany(
      this.prisma,
      this.crypto,
      who.profileId,
    );
    const address = billingAddress(company.country, input.address);

    await this.closeOpenPayment(campaignId);
    const { payment, campaign } = await this.startPayment(who, campaignId);
    try {
      const customerId = await this.saveCustomer(
        who,
        payment.id,
        company,
        address,
      );
      const session = await this.openCheckout(
        who,
        payment,
        campaign,
        company,
        customerId,
      );
      const { count } = await this.prisma.adCampaignPayment.updateMany({
        where: { id: payment.id, status: 'PENDING', checkoutSessionId: null },
        data: { checkoutSessionId: session.id },
      });
      if (count === 0 || !session.url) {
        // It was given up while its page was being made: nobody pays there.
        await this.stripe.expireCheckoutSession(session.id);
        throw inProgress();
      }
      return { paymentId: payment.id, url: session.url };
    } catch (error) {
      // Nobody was given a page to pay on: the draft may change again.
      await this.markCancelled(payment.id);
      throw addressRefusal(error);
    }
  }

  // The advertiser gives the open payment up, to change the draft. Like
  // reading and deleting, it asks only that the campaign is one's own.
  async giveUp(who: Advertiser, campaignId: string): Promise<AdCampaignView> {
    await this.assertOwn(who, campaignId);
    await this.closeOpenPayment(campaignId);
    return this.campaigns.get(who, campaignId);
  }

  // The invoice of a payment, on the provider's page.
  async invoice(
    who: Advertiser,
    campaignId: string,
    paymentId: string,
  ): Promise<AdInvoiceLink> {
    const payment = await this.prisma.adCampaignPayment.findFirst({
      where: {
        id: paymentId,
        campaignId,
        campaign: campaignsOf(who),
        status: { in: ['PAID', 'NOT_APPLIED'] },
      },
      select: { checkoutSessionId: true },
    });
    if (!payment?.checkoutSessionId) {
      throw AppException.NotFound(
        ErrorCode.AD_PAYMENT_NOT_FOUND,
        'No paid payment of this campaign has this id',
      );
    }
    const { invoice } = await this.stripe.getCheckoutSession(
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

  // Who has an advertising payment the bank took back, or may take back,
  // buys nothing more until that is settled.
  private async assertNothingDisputed(userId: string) {
    const dispute = await this.prisma.paymentDispute.findFirst({
      where: {
        status: { notIn: SETTLED_DISPUTES },
        transaction: { type: 'AD_CAMPAIGN_PAYMENT', senderId: userId },
      },
      select: { id: true },
    });
    if (dispute) {
      throw AppException.Forbidden(
        ErrorCode.AD_PAYMENT_DISPUTED,
        'An earlier advertising payment is disputed',
      );
    }
  }

  // Closes the payment page left open, if there is one, so that nobody can
  // pay on it. Refused when it was paid already or another request is making
  // it now.
  private async closeOpenPayment(campaignId: string): Promise<void> {
    const open = await this.prisma.adCampaignPayment.findFirst({
      where: { campaignId, status: 'PENDING' },
      select: {
        id: true,
        createdAt: true,
        customerId: true,
        checkoutSessionId: true,
      },
    });
    if (!open) return;
    await this.expireAtProvider(open);
    await this.markCancelled(open.id);
  }

  private async expireAtProvider(open: OpenPayment): Promise<void> {
    if (!open.checkoutSessionId) {
      if (Date.now() - open.createdAt.getTime() < OPENING_MS) {
        throw inProgress();
      }
      // A request stopped half-way: its page may have been made without
      // being written down.
      if (!open.customerId) return;
      const sessions = await this.stripe.listOpenCheckoutSessions(
        open.customerId,
      );
      for (const session of sessions) {
        if (session.metadata?.adPaymentId === open.id) {
          await this.stripe.expireCheckoutSession(session.id);
        }
      }
      return;
    }
    try {
      await this.stripe.expireCheckoutSession(open.checkoutSessionId);
    } catch (error) {
      // The provider refuses to close one that is not open: it was paid, or
      // it had expired.
      const { status } = await this.stripe.getCheckoutSession(
        open.checkoutSessionId,
      );
      if (status === 'complete') throw inProgress();
      if (status !== 'expired') throw error;
    }
  }

  private async markCancelled(paymentId: string): Promise<void> {
    await this.prisma.adCampaignPayment.updateMany({
      where: { id: paymentId, status: 'PENDING' },
      data: { status: 'CANCELLED' },
    });
  }

  // Writes the payment down with the amount the campaign costs now. From
  // here on, and until it is closed, the draft does not change.
  private startPayment(who: Advertiser, campaignId: string) {
    return this.prisma.$transaction(async (tx) => {
      await holdDraft(tx, who, campaignId);
      const campaign = await tx.adCampaign.findFirst({
        where: { id: campaignId, ...campaignsOf(who) },
        select: AD_CAMPAIGN_SELECT,
      });
      if (!campaign) throw campaignNotFound();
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
      const payment = await tx.adCampaignPayment.create({
        data: {
          campaignId,
          userId: who.userId,
          budgetCents: campaignCostCents(campaign.adSets),
          termsVersion: AD_TERMS_VERSION,
          termsAcceptedAt: now,
        },
        select: { id: true, budgetCents: true },
      });
      return { payment, campaign };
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
    const customerId = await this.stripe.saveCompanyCustomer({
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
    customerId: string,
  ) {
    const days = campaign.adSets.flatMap(({ startsOn, endsOn }) => [
      startsOn.getTime(),
      endsOn.getTime(),
    ]);
    const [first, last] = [Math.min(...days), Math.max(...days)].map((day) =>
      utcDay(new Date(day)),
    );
    const metadata = {
      type: AD_CAMPAIGN_CHECKOUT,
      adPaymentId: payment.id,
      campaignId: campaign.id,
      userId: who.userId,
      adTermsVersion: AD_TERMS_VERSION,
    };
    const page = `${this.config.get<string>('FRONTEND_URL')}/creator/ads`;
    return this.stripe.createCheckoutSession(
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
                description: `${campaign.name} (${first} – ${last})`,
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
            description: `CircleSfera Ads: ${campaign.name} (${first} – ${last})`,
            metadata,
            rendering_options: { amount_tax_display: 'exclude_tax' },
            ...(company.invoiceField && {
              custom_fields: [company.invoiceField],
            }),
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
