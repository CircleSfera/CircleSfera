import {
  AD_PAYMENT_STATUSES,
  AD_TERMS_VERSION,
  type AdBillingAddress,
  ErrorCode,
} from '@circlesfera/shared';
import { $Enums } from '@prisma/client';
import * as Sentry from '@sentry/nestjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { endAdCampaignsOf, unspentWithVat } from '../common/ads/ad-refund.js';
import { AppException } from '../common/errors/app.exception.js';
import {
  FakeAdCampaigns,
  type FakeAdSet,
  type FakeCampaign,
  NOT_REVIEWED,
} from '../common/testing/fake-ad-campaigns.js';
import { askVies } from '../company-verification/company-checks.js';
import { paymentEventServices } from '../payments/testing/payment-event-services.js';
import { RefundedOutsideError } from '../stripe/stripe-refunds.service.js';
import { AdCampaignsService } from './ad-campaigns.service.js';
import { AdPaymentsService } from './ad-payments.service.js';
import { AdRefundsService } from './ad-refunds.service.js';
import { AdSetsService } from './ad-sets.service.js';
import { AdsAccessService } from './ads-access.service.js';

vi.mock('../company-verification/company-checks.js', () => ({
  askVies: vi.fn(),
}));
vi.mock('@sentry/nestjs', () => ({ captureMessage: vi.fn() }));

const owner = { userId: 'ana', profileId: 'shop' };
const stranger = { userId: 'eva', profileId: 'rival' };
const member = { userId: 'leo', profileId: 'shop' };

const address: AdBillingAddress = {
  line1: 'Calle Mayor 1',
  city: 'Madrid',
  postalCode: '28001',
};
const input = { termsVersion: AD_TERMS_VERSION, address };

const failsWith = (errorCode: string) => expect.objectContaining({ errorCode });

type Session = {
  id: string;
  url: string;
  status: 'open' | 'complete' | 'expired';
  metadata: Record<string, string>;
  params: any;
  key?: string;
};

// The payment provider: its payment pages and customers, as it keeps them.
class FakeProvider {
  sessions: Session[] = [];
  customers: any[] = [];
  // What was refunded of each payment, in cents.
  refunded: Record<string, number> = {};
  paused = false;
  // What happens while a page is being made.
  whileOpening: () => Promise<void> = async () => undefined;

  assertPaymentsEnabled = async () => {
    if (this.paused) throw { errorCode: 'PAYMENTS_PAUSED' };
  };
  cardOnlyPaymentMethods = () => ({ payment_method_configuration: 'pmc_1' });
  saveCompanyCustomer = vi.fn(async (params: any) => {
    const id = params.customerId ?? `cus_${this.customers.length + 1}`;
    this.customers.push({ ...params, id });
    return id;
  });
  createCheckoutSession = async (params: any, options: any) => {
    await this.whileOpening();
    const session: Session = {
      id: `cs_${this.sessions.length + 1}`,
      url: `https://pay.example/${this.sessions.length + 1}`,
      status: 'open',
      metadata: params.metadata,
      params,
      key: options.idempotencyKey,
    };
    this.sessions.push(session);
    return session;
  };
  getCheckoutSession = async (id: string): Promise<any> => {
    const session = this.sessions.find((one) => one.id === id);
    if (!session) throw new Error('No such session');
    return session;
  };
  getChargeOfPayment = async (id: string): Promise<any> => ({
    payment_intent: id,
    amount: 6050,
    amount_refunded: this.refunded[id] ?? 0,
  });
  listOpenCheckoutSessions = async (customer: string) =>
    this.sessions.filter(
      (one) => one.status === 'open' && one.params.customer === customer,
    );
  expireCheckoutSession = async (id: string) => {
    const session = await this.getCheckoutSession(id);
    if (session.status !== 'open') throw new Error('Session is not open');
    session.status = 'expired';
  };
  // The credit notes made, one for each refund, 21% of VAT.
  notes: any[] = [];
  refundWithCreditNote = vi.fn(async (asked: any) => {
    const made = this.notes.find(
      (one) => one.key === asked.metadata.adPaymentId,
    );
    if (made) return made;
    const vatCents = Math.round(asked.amountBeforeTaxCents * 0.21);
    const n = this.notes.length + 1;
    const note = {
      key: asked.metadata.adPaymentId,
      creditNoteId: `cn_${n}`,
      refundId: `re_${n}`,
      status: 'succeeded',
      isStopped: false,
      totalCents: asked.amountBeforeTaxCents + vatCents,
      vatCents,
      currency: 'eur',
    };
    this.notes.push(note);
    return note;
  });
  getCreditNotePdf = async (id: string) => `https://pay.example/${id}.pdf`;
  open = () => this.sessions.filter((one) => one.status === 'open');
}

describe('paying a campaign', () => {
  let db: FakeAdCampaigns;
  let provider: FakeProvider;
  let campaigns: AdCampaignsService;
  let adSets: AdSetsService;
  let payments: AdPaymentsService;
  let refunds: AdRefundsService;
  let events: ReturnType<typeof paymentEventServices>;
  let alerts: ReturnType<typeof vi.fn>;
  let open: boolean;

  // A campaign ready to be paid: 5 euros a day for 10 days.
  const ready = (change: object = {}, set: object = {}) => {
    const campaign: FakeCampaign = {
      ...db.stamp(),
      profileId: 'shop',
      name: 'Spring',
      objective: 'REACH' as const,
      status: 'DRAFT',
      disputedAt: null,
      ...change,
    };
    const adSet = {
      ...db.stamp(),
      campaignId: campaign.id,
      name: 'Spain',
      budgetType: 'DAILY' as const,
      budgetCents: 500,
      startsOn: new Date('2026-03-10'),
      endsOn: new Date('2026-03-19'),
      countries: [],
      languages: ['es' as const],
      topics: [],
      placements: ['FEED' as const],
      ...set,
    };
    db.campaigns.push(campaign);
    db.adSets.push(adSet);
    db.ads.push({
      ...db.stamp(),
      adSetId: adSet.id,
      name: 'Photo',
      postId: 'post-1',
      destinationUrl: null,
      payerName: null,
      political: false,
      politicalDeclaredAt: new Date('2026-03-01'),
      ...NOT_REVIEWED,
    });
    return campaign;
  };

  // The provider's notice that a page was paid, with 21% of VAT unless said.
  const notice = (session: Session, change: object = {}) => {
    const net = session.params.line_items[0].price_data.unit_amount;
    const vat = Math.round(net * 0.21);
    return {
      id: session.id,
      metadata: session.metadata,
      payment_intent: `pi_${session.id}`,
      amount_total: net + vat,
      total_details: { amount_tax: vat },
      currency: 'eur',
      ...change,
    } as never;
  };
  const payOn = async (session: Session, change: object = {}) => {
    session.status = 'complete';
    await events.payments.handleCheckoutSessionCompleted(
      notice(session, change),
    );
  };
  const paid = async () => {
    const campaign = ready();
    await payments.pay(owner, campaign.id, input);
    const session = provider.sessions[provider.sessions.length - 1];
    await payOn(session);
    return { campaign, session };
  };
  const dispute = (
    session: Session,
    status: string,
    id = 'dp_1',
    amountCents = 6050,
  ) => {
    const known = db.disputes.find((one) => one.stripeDisputeId === id);
    if (known) known.status = status;
    else {
      db.disputes.push({
        id: `dispute-${id}`,
        stripeDisputeId: id,
        stripePaymentIntentId: `pi_${session.id}`,
        transactionId: null,
        status,
        amountCents,
        currency: 'EUR',
        settledAt: null,
      });
    }
    return events.disputes.applyDisputeToPayment({
      id,
      payment_intent: `pi_${session.id}`,
      status,
    });
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-10T12:00Z') });
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_live_fake');
    vi.mocked(askVies).mockReset().mockResolvedValue(null);
    vi.mocked(Sentry.captureMessage).mockReset();
    db = new FakeAdCampaigns();
    const profile = {
      accountType: 'BUSINESS',
      verificationLevel: 'BUSINESS',
      privacyLevel: 'PUBLIC',
      isAccountBanned: false,
      suspendedUntil: null,
    };
    db.profiles.push(
      { ...profile, id: 'shop', userId: 'ana' },
      { ...profile, id: 'rival', userId: 'eva' },
    );
    db.companies.push(
      ...['shop', 'rival'].map((profileId) => ({
        profileId,
        status: 'APPROVED',
        legalName: 'Acme SL',
        country: 'ES',
        taxId: 'B12345674',
        registrationNumber: null,
        domain: 'acme.es',
        viesValid: true,
      })),
    );
    db.users.push(
      ...['ana', 'eva', 'leo'].map((id) => ({
        id,
        email: `${id}@example.com`,
        locale: 'es',
        dateOfBirth: new Date('1990-01-15'),
        isTestAccount: false,
      })),
    );
    db.posts.push({
      id: 'post-1',
      profileId: 'shop',
      visibility: 'PUBLIC',
      scheduledStatus: 'PUBLISHED',
      moderationStatus: 'VISIBLE',
      moderationPassedAt: new Date('2026-02-01'),
      deletedAt: null,
      archivedAt: null,
    });
    open = true;
    provider = new FakeProvider();
    const prisma = db.prisma() as never;
    const crypto = { decrypt: (text: string) => text } as never;
    const access = new AdsAccessService(prisma, crypto, {
      isEnabled: async () => open,
    } as never);
    campaigns = new AdCampaignsService(prisma, access);
    adSets = new AdSetsService(prisma, access);
    alerts = vi.fn().mockResolvedValue([true]);
    events = paymentEventServices(prisma, { emitAsync: alerts } as never);
    refunds = new AdRefundsService(prisma, provider as never);
    payments = new AdPaymentsService(
      prisma,
      access,
      campaigns,
      provider as never,
      provider as never,
      provider as never,
      refunds,
      crypto,
      { get: () => 'https://circlesfera.test' } as never,
      events.payments,
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('says the same as the database, value for value', () => {
    expect(Object.values($Enums.AdPaymentStatus)).toEqual([
      ...AD_PAYMENT_STATUSES,
    ]);
  });

  // Asks while somebody else holds the campaign, and is let through once
  // another day has begun.
  const waitedInto = async (
    day: string,
    campaign: { id: string },
    ask: () => Promise<unknown>,
  ) => {
    let letGo = () => {};
    db.held.set(
      campaign.id,
      new Promise((resolve) => {
        letGo = resolve;
      }),
    );
    // Whoever finds it held asks for what it has to wait for.
    const waiting = vi.spyOn(db.held, 'get');
    const asked = ask();
    asked.catch(() => undefined);
    while (waiting.mock.calls.length === 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    vi.setSystemTime(new Date(`${day}T00:01Z`));
    db.held.delete(campaign.id);
    letGo();
    return asked;
  };

  describe('the page to pay on', () => {
    it('is not made for a draft whose first day passed while it waited', async () => {
      const campaign = ready();
      await expect(
        waitedInto('2026-03-11', campaign, () =>
          payments.pay(owner, campaign.id, input),
        ),
      ).rejects.toEqual(failsWith('AD_CAMPAIGN_NOT_READY'));
      expect(db.payments).toEqual([]);
      expect(provider.sessions).toEqual([]);
    });

    it('charges what the server works out, VAT apart, with an invoice to the company', async () => {
      const campaign = ready();
      const checkout = await payments.pay(owner, campaign.id, input);

      const [session] = provider.sessions;
      expect(checkout).toEqual({
        paymentId: db.payments[0].id,
        url: session.url,
      });
      expect(session.params).toMatchObject({
        mode: 'payment',
        customer: 'cus_1',
        automatic_tax: { enabled: true },
        payment_method_configuration: 'pmc_1',
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: 'eur',
              unit_amount: 5000,
              tax_behavior: 'exclusive',
            },
          },
        ],
        invoice_creation: {
          enabled: true,
          invoice_data: {
            description: 'CircleSfera Ads: Spring (2026-03-10 – 2026-03-19)',
            custom_fields: [{ name: 'NIF', value: 'B12345674' }],
          },
        },
        metadata: {
          type: 'AD_CAMPAIGN',
          adPaymentId: db.payments[0].id,
          campaignId: campaign.id,
          userId: 'ana',
          adTermsVersion: AD_TERMS_VERSION,
        },
      });
      // The page never replaces the address the VAT is worked out for.
      expect(session.params).not.toHaveProperty('customer_update');
      const minutes = (session.params.expires_at * 1000 - Date.now()) / 60_000;
      expect(minutes).toBeGreaterThan(30);
      expect(minutes).toBeLessThan(60);
      expect(provider.customers[0]).toMatchObject({
        customerId: null,
        name: 'Acme SL',
        email: 'ana@example.com',
        locale: 'es',
        address: { country: 'ES', line1: 'Calle Mayor 1', line2: '' },
        euVatId: null,
      });
    });

    it('keeps which terms were accepted, and when', async () => {
      await payments.pay(owner, ready().id, input);
      expect(db.payments[0]).toMatchObject({
        userId: 'ana',
        status: 'PENDING',
        budgetCents: 5000,
        termsVersion: AD_TERMS_VERSION,
        termsAcceptedAt: new Date('2026-03-10T12:00Z'),
        // What decided the VAT, for staff to check.
        billingCountry: 'ES',
        billingPostalCode: '28001',
      });
    });

    it('uses the same customer for the next payment of the Profile', async () => {
      await payments.pay(owner, ready().id, input);
      await payments.pay(owner, ready().id, input);
      expect(provider.customers.map((one) => one.customerId)).toEqual([
        null,
        'cus_1',
      ]);
    });
  });

  describe('the VAT', () => {
    const from = (change: object) => Object.assign(db.companies[0], change);

    it.each([
      ['VIES confirms it now', { valid: true, name: null }, null, true],
      ['VIES denies it now', { valid: false, name: null }, true, false],
      ['VIES does not answer, but had confirmed it', null, true, true],
      ['VIES does not answer, and had not', null, null, false],
      ['VIES does not answer, and had denied it', null, false, false],
    ])(
      'is taken off for a company of another member state only when its number is good: %s',
      async (_case, answer, viesValid, without) => {
        from({ country: 'GR', taxId: '123456789', viesValid });
        vi.mocked(askVies).mockResolvedValue(answer);
        await payments.pay(owner, ready().id, input);

        expect(askVies).toHaveBeenCalledWith('GR', '123456789');
        expect(provider.customers[0].euVatId).toBe(
          without ? 'EL123456789' : null,
        );
        // A number the provider is not told of is printed all the same.
        expect(
          provider.sessions[0].params.invoice_creation.invoice_data
            .custom_fields,
        ).toEqual(
          without ? undefined : [{ name: 'Tax ID', value: '123456789' }],
        );
      },
    );

    it('is never taken off for a Spanish company', async () => {
      await payments.pay(owner, ready().id, input);
      expect(askVies).not.toHaveBeenCalled();
      expect(provider.customers[0].euVatId).toBeNull();
    });

    it('follows the country the verification proved, outside the EU too', async () => {
      from({ country: 'US', taxId: null, registrationNumber: '123456789' });
      await payments.pay(owner, ready().id, {
        ...input,
        address: { line1: 'Main St 1', city: 'Austin', state: 'TX' },
      });
      expect(provider.customers[0]).toMatchObject({
        address: { country: 'US', state: 'TX', postal_code: '' },
        euVatId: null,
      });
    });

    it('asks a Spanish company for a postal code of Spain, which decides the tax', async () => {
      for (const postalCode of [undefined, '99999', '00001', '2800', '53001']) {
        await expect(
          payments.pay(owner, ready().id, {
            ...input,
            address: { ...address, postalCode },
          }),
        ).rejects.toEqual(failsWith('AD_BILLING_ADDRESS_INVALID'));
      }
      expect(db.payments).toEqual([]);
    });

    it('tells an address the provider refuses, and leaves the draft free', async () => {
      const campaign = ready();
      provider.saveCompanyCustomer.mockRejectedValueOnce(
        Object.assign(new Error('x'), {
          code: 'customer_tax_location_invalid',
        }),
      );
      await expect(payments.pay(owner, campaign.id, input)).rejects.toEqual(
        failsWith('AD_BILLING_ADDRESS_INVALID'),
      );
      expect(db.payments[0].status).toBe('CANCELLED');
      await campaigns.update(owner, campaign.id, { name: 'Summer' });
    });
  });

  describe('what it asks for', () => {
    it.each([
      ['the Ads Manager open', 'ADS_NOT_OPEN', () => (open = false)],
      [
        'a payer 18 or older',
        'PAYER_UNDER_AGE',
        () => {
          db.users[0].dateOfBirth = new Date('2010-01-15');
        },
      ],
      [
        'a verified company',
        'ADS_COMPANY_NOT_VERIFIED',
        () => {
          db.companies = [];
        },
      ],
      [
        'payments not paused',
        'PAYMENTS_PAUSED',
        () => (provider.paused = true),
      ],
    ])('%s', async (_case, errorCode, spoil) => {
      const campaign = ready();
      spoil();
      await expect(payments.pay(owner, campaign.id, input)).rejects.toEqual(
        failsWith(errorCode),
      );
      expect(db.payments).toEqual([]);
      expect(provider.sessions).toEqual([]);
    });

    it('a real account: a Test Account moves no real money', async () => {
      db.users[0].isTestAccount = true;
      await expect(payments.pay(owner, ready().id, input)).rejects.toThrow(
        'TEST_ACCOUNT_NO_REAL_MONEY',
      );
      expect(provider.sessions).toEqual([]);
    });

    it('the terms as they are now', async () => {
      await expect(
        payments.pay(owner, ready().id, { ...input, termsVersion: 'old' }),
      ).rejects.toEqual(failsWith('AD_TERMS_OUTDATED'));
    });

    it('a campaign of one’s own', async () => {
      const campaign = ready();
      await expect(payments.pay(stranger, campaign.id, input)).rejects.toEqual(
        failsWith('AD_CAMPAIGN_NOT_FOUND'),
      );
      await expect(payments.pay(member, campaign.id, input)).rejects.toEqual(
        failsWith('PROFILE_NOT_FOUND'),
      );
      await payments.pay(owner, campaign.id, input);
      for (const other of [stranger, member]) {
        await expect(payments.giveUp(other, campaign.id)).rejects.toEqual(
          failsWith('AD_CAMPAIGN_NOT_FOUND'),
        );
      }
      expect(provider.open()).toHaveLength(1);
    });

    it('a draft with nothing missing, its posts checked at that moment', async () => {
      const campaign = ready();
      db.posts[0].visibility = 'FOLLOWERS';
      await expect(payments.pay(owner, campaign.id, input)).rejects.toEqual(
        expect.objectContaining({
          errorCode: 'AD_CAMPAIGN_NOT_READY',
          details: { problems: ['POST_NOT_AVAILABLE'] },
        }),
      );
      expect(db.payments).toEqual([]);
    });
  });

  describe('one payment, whatever is repeated', () => {
    it('closes the page before when it is asked for again', async () => {
      const campaign = ready();
      await payments.pay(owner, campaign.id, input);
      const second = await payments.pay(owner, campaign.id, input);
      expect(provider.sessions.map((one) => one.status)).toEqual([
        'expired',
        'open',
      ]);
      expect(provider.open()[0].url).toBe(second.url);
      expect(db.payments.map((one) => one.status)).toEqual([
        'CANCELLED',
        'PENDING',
      ]);
    });

    it('opens one page when asked twice at the same moment', async () => {
      const campaign = ready();
      const results = await Promise.allSettled([
        payments.pay(owner, campaign.id, input),
        payments.pay(owner, campaign.id, input),
      ]);
      expect(results.filter((one) => one.status === 'fulfilled')).toHaveLength(
        1,
      );
      expect(provider.open()).toHaveLength(1);
      expect(
        db.payments.filter((one) => one.status === 'PENDING'),
      ).toHaveLength(1);
    });

    it('does not open another page while the provider processes the payment', async () => {
      const campaign = ready();
      await payments.pay(owner, campaign.id, input);
      const [session] = provider.sessions;
      session.status = 'complete';
      await expect(payments.pay(owner, campaign.id, input)).rejects.toEqual(
        failsWith('AD_PAYMENT_IN_PROGRESS'),
      );
      await expect(payments.giveUp(owner, campaign.id)).rejects.toEqual(
        failsWith('AD_PAYMENT_IN_PROGRESS'),
      );
      expect(provider.sessions).toHaveLength(1);
      expect(db.payments[0].status).toBe('PENDING');
    });

    it('records a payment whose notice never came, when asked to pay again or to give it up', async () => {
      const again = ready();
      await payments.pay(owner, again.id, input);
      const givenUp = ready();
      await payments.pay(owner, givenUp.id, input);
      for (const session of provider.sessions) {
        session.status = 'complete';
        Object.assign(session, notice(session), { payment_status: 'paid' });
      }
      await expect(payments.pay(owner, again.id, input)).rejects.toEqual(
        failsWith('AD_CAMPAIGN_NOT_DRAFT'),
      );
      expect(await payments.giveUp(owner, givenUp.id)).toMatchObject({
        status: 'IN_REVIEW',
        payments: [{ status: 'PAID' }],
      });
      expect(db.payments.map((one) => one.status)).toEqual(['PAID', 'PAID']);
      expect(provider.sessions).toHaveLength(2);
      // The notice, when it comes, changes nothing.
      for (const session of provider.sessions) await payOn(session);
      expect(db.transactions).toHaveLength(2);
      expect(alerts).toHaveBeenCalledTimes(2);
    });

    // Paid on the provider's page, and nobody was told.
    const paidUntold = async (change: object = {}) => {
      const campaign = ready();
      await payments.pay(owner, campaign.id, input);
      const session = provider.sessions[provider.sessions.length - 1];
      session.status = 'complete';
      Object.assign(session, notice(session, change), {
        payment_status: 'paid',
      });
      return { campaign, session };
    };

    it('tells the person of a payment that does not match before taking another', async () => {
      const { campaign } = await paidUntold({ currency: 'usd' });
      await expect(payments.pay(owner, campaign.id, input)).rejects.toEqual(
        failsWith('AD_PAYMENT_NOT_APPLIED'),
      );
      expect(provider.sessions).toHaveLength(1);
      await payments.pay(owner, campaign.id, input);
      expect(provider.sessions).toHaveLength(2);
    });

    it('never runs a campaign whose untold payment was refunded meanwhile', async () => {
      const { campaign, session } = await paidUntold();
      Object.assign(session, { payment_intent: { id: 'pi_object' } });
      provider.refunded.pi_object = 6050;
      expect((await payments.giveUp(owner, campaign.id)).status).toBe(
        'CANCELLED',
      );
      expect(db.transactions[0].status).toBe('REFUNDED');
    });

    it('lets the draft change when the provider does not know its page', async () => {
      const campaign = ready();
      await payments.pay(owner, campaign.id, input);
      provider.expireCheckoutSession = async () => {
        throw { code: 'resource_missing' };
      };
      await payments.giveUp(owner, campaign.id);
      expect(db.payments[0].status).toBe('CANCELLED');
    });

    it('settles by itself what nobody came back to, and nothing still open', async () => {
      const { campaign: untold } = await paidUntold();
      const left = ready();
      await payments.pay(owner, left.id, input);
      const broken = ready();
      await payments.pay(owner, broken.id, input);
      const free = ready();
      await payments.pay(owner, free.id, input);
      const page = provider.sessions[3];
      Object.assign(page, { status: 'complete', payment_status: 'paid' });
      Object.assign(page, notice(page, { payment_intent: null }));
      db.payments[2].checkoutSessionId = 'cs_unknown';

      vi.setSystemTime(new Date('2026-03-10T13:59Z'));
      await payments.settleForgotten();
      expect(db.payments.every((one) => one.status === 'PENDING')).toBe(true);

      vi.setSystemTime(new Date('2026-03-10T14:01Z'));
      await payments.settleForgotten();
      // One that cannot be asked about stops none of the others.
      expect(db.payments.map((one) => one.status)).toEqual([
        'PAID',
        'CANCELLED',
        'PENDING',
        'PAID',
      ]);
      expect([untold.status, left.status]).toEqual(['IN_REVIEW', 'DRAFT']);
      expect(provider.sessions[1].status).toBe('expired');
    });

    it('opens another when the page expired and its notice was lost', async () => {
      const campaign = ready();
      await payments.pay(owner, campaign.id, input);
      provider.sessions[0].status = 'expired';
      await payments.pay(owner, campaign.id, input);
      expect(provider.open()).toHaveLength(1);
    });

    it('closes a page made by a request that stopped before writing it down', async () => {
      const campaign = ready();
      await payments.pay(owner, campaign.id, input);
      db.payments[0].checkoutSessionId = null;
      await expect(payments.pay(owner, campaign.id, input)).rejects.toEqual(
        failsWith('AD_PAYMENT_IN_PROGRESS'),
      );
      db.payments[0].createdAt = new Date('2026-03-10T11:54Z');
      await payments.pay(owner, campaign.id, input);
      expect(provider.sessions.map((one) => one.status)).toEqual([
        'expired',
        'open',
      ]);
    });

    it('closes the page it was making when the payment was given up meanwhile', async () => {
      const campaign = ready();
      provider.whileOpening = async () => {
        db.payments[0].status = 'CANCELLED';
      };
      await expect(payments.pay(owner, campaign.id, input)).rejects.toEqual(
        failsWith('AD_PAYMENT_IN_PROGRESS'),
      );
      expect(provider.open()).toEqual([]);
    });
  });

  describe('when making the page fails', () => {
    const stored = () => db.payments[0].status;

    it('keeps the payment open while a page may be open, and closes it first', async () => {
      const campaign = ready();
      const { expireCheckoutSession } = provider;
      const real = provider.createCheckoutSession;
      // Made by the provider, and its answer lost.
      provider.createCheckoutSession = async (params, options) => {
        await real(params, options);
        throw Object.assign(new Error('x'), { type: 'StripeConnectionError' });
      };
      await expect(payments.pay(owner, campaign.id, input)).rejects.toThrow();
      expect(stored()).toBe('PENDING');

      provider.createCheckoutSession = real;
      vi.setSystemTime(new Date('2026-03-10T12:06Z'));
      await payments.pay(owner, campaign.id, input);
      expect(provider.open()).toHaveLength(1);
      expect(stored()).toBe('CANCELLED');

      // Made and answered, but neither written down nor closed.
      const other = ready();
      provider.whileOpening = async () => {
        db.payments[2].checkoutSessionId = 'other';
        provider.expireCheckoutSession = async () => {
          throw new Error('provider down');
        };
      };
      await expect(payments.pay(owner, other.id, input)).rejects.toEqual(
        failsWith('AD_PAYMENT_IN_PROGRESS'),
      );
      expect(db.payments[2].status).toBe('PENDING');
      provider.expireCheckoutSession = expireCheckoutSession;
    });

    it.each([
      [
        'the provider refused to make it',
        Object.assign(new Error('x'), { type: 'StripeInvalidRequestError' }),
      ],
      [
        'payments were paused meanwhile',
        AppException.Forbidden(ErrorCode.PAYMENTS_PAUSED, 'paused'),
      ],
    ])('lets the draft change when %s', async (_, refusal) => {
      const campaign = ready();
      provider.createCheckoutSession = async () => {
        throw refusal;
      };
      await expect(payments.pay(owner, campaign.id, input)).rejects.toBe(
        refusal,
      );
      expect(stored()).toBe('CANCELLED');
    });
  });

  describe('while it is open', () => {
    it('the draft does not change, until it is given up', async () => {
      const campaign = ready();
      await payments.pay(owner, campaign.id, input);
      const [adSet] = db.adSets;
      for (const write of [
        () => campaigns.update(owner, campaign.id, { name: 'x' }),
        () => campaigns.remove(owner, campaign.id),
        () => adSets.update(owner, adSet.id, { budgetCents: 100_000 }),
        () => adSets.remove(owner, adSet.id),
      ]) {
        await expect(write()).rejects.toEqual(
          failsWith('AD_CAMPAIGN_BEING_PAID'),
        );
      }
      expect(await campaigns.get(owner, campaign.id)).toMatchObject({
        beingPaid: true,
        payments: [{ status: 'PENDING', budgetCents: 5000, vatCents: null }],
      });

      // Also once the Ads Manager is closed: it is one's own draft.
      open = false;
      expect(await payments.giveUp(owner, campaign.id)).toMatchObject({
        beingPaid: false,
        payments: [],
      });
      open = true;
      expect(provider.open()).toEqual([]);
      await adSets.update(owner, adSet.id, { budgetCents: 600 });
      await campaigns.remove(owner, campaign.id);
      expect(db.payments).toEqual([]);
    });

    it('changes again once the page expires', async () => {
      const campaign = ready();
      await payments.pay(owner, campaign.id, input);
      await events.payments.handleCheckoutSessionExpired(
        notice(provider.sessions[0]),
      );
      expect(db.payments[0].status).toBe('CANCELLED');
      await campaigns.update(owner, campaign.id, { name: 'x' });
    });
  });

  describe('once it is paid', () => {
    it('goes to review, with the money in the ledger, once', async () => {
      const { campaign, session } = await paid();
      await payOn(session);

      expect(await campaigns.get(owner, campaign.id)).toMatchObject({
        status: 'IN_REVIEW',
        beingPaid: false,
        disputed: false,
        payments: [
          {
            status: 'PAID',
            budgetCents: 5000,
            vatCents: 1050,
            totalCents: 6050,
            paidAt: '2026-03-10T12:00:00.000Z',
          },
        ],
      });
      expect(db.transactions).toHaveLength(1);
      expect(db.transactions[0]).toMatchObject({
        type: 'AD_CAMPAIGN_PAYMENT',
        amount: 6050,
        vatCents: 1050,
        currency: 'EUR',
        status: 'COMPLETED',
        senderId: 'ana',
        adPaymentId: db.payments[0].id,
        stripePaymentIntentId: `pi_${session.id}`,
      });
      expect(alerts).toHaveBeenCalledTimes(1);
    });

    it('stays paid when a late notice says the page expired', async () => {
      const { session } = await paid();
      await events.payments.handleCheckoutSessionExpired(notice(session));
      expect(db.payments[0].status).toBe('PAID');
    });

    it('waits for a withdrawal of the access being written, and finds it', async () => {
      const campaign = ready();
      await payments.pay(owner, campaign.id, input);
      let release = () => {};
      db.held.set(
        owner.userId,
        new Promise((resolve) => {
          release = () => {
            db.held.delete(owner.userId);
            resolve();
          };
        }),
      );
      const told = payOn(provider.sessions[0]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(db.payments[0].status).toBe('PENDING');
      db.withdrawals.push({
        id: 'withdrawal',
        userId: owner.userId,
        restoredAt: null,
      });
      release();
      await told;
      expect(db.payments[0].status).toBe('NOT_APPLIED');
      expect(campaign.status).toBe('DRAFT');
    });

    it.each([
      [
        'the campaign was erased meanwhile',
        () => {
          db.campaigns = [];
          db.payments[0].campaignId = null;
        },
        {},
      ],
      [
        'the payment had been given up',
        () => {
          db.payments[0].status = 'CANCELLED';
        },
        {},
      ],
      [
        'staff had withdrawn the access to advertising',
        () => {
          db.withdrawals.push({
            id: 'withdrawal',
            userId: owner.userId,
            restoredAt: null,
          });
        },
        {},
      ],
      [
        'another amount was charged',
        () => undefined,
        { amount_total: 121, total_details: { amount_tax: 21 } },
      ],
      ['another currency was charged', () => undefined, { currency: 'usd' }],
    ])(
      'keeps the money in the ledger and gives it back whole when %s',
      async (_case, spoil, change) => {
        const campaign = ready();
        await payments.pay(owner, campaign.id, input);
        spoil();
        await payOn(provider.sessions[0], change);
        expect(db.payments[0].status).toBe('NOT_APPLIED');
        expect(campaign.status).toBe('DRAFT');
        expect(db.transactions).toHaveLength(1);
        expect(alerts).toHaveBeenCalledWith(
          'payment.alert',
          expect.objectContaining({
            eventType: 'Ad Campaign Payment not applied',
          }),
        );

        const { amount, vatCents } = db.transactions[0] as any;
        // Staff would be told to give back all of it, too.
        expect(unspentWithVat(db.payments[0] as any)).toBe(amount);
        await refunds.refundWhatIsDue();
        await refunds.refundWhatIsDue();
        expect(provider.refundWithCreditNote).toHaveBeenCalledTimes(1);
        expect(provider.refundWithCreditNote).toHaveBeenCalledWith(
          expect.objectContaining({ amountBeforeTaxCents: amount - vatCents }),
        );
        expect(db.payments[0].closedAt).toEqual(expect.any(Date));
      },
    );

    it('keeps the money of a notice that names no payment, or one unknown', async () => {
      await payments.pay(owner, ready().id, input);
      const [session] = provider.sessions;
      const type = 'AD_CAMPAIGN';
      await payOn(session, { metadata: { type }, payment_intent: null });
      await payOn(session, { metadata: { type, adPaymentId: 'gone' } });
      expect(
        db.transactions.map((one) => [
          one.stripePaymentIntentId,
          one.amount,
          one.adPaymentId,
          one.senderId,
        ]),
      ).toEqual([
        [session.id, 6050, null, null],
        [`pi_${session.id}`, 6050, null, null],
      ]);
      expect(db.payments[0].status).toBe('PENDING');
      // Nobody gives it back but staff: they are asked to.
      expect(alerts).toHaveBeenCalledWith(
        'payment.alert',
        expect.objectContaining({ eventType: 'Ad Campaign Payment to refund' }),
      );
    });

    it('takes the figures as nothing when the provider gives none', async () => {
      await payments.pay(owner, ready().id, input);
      await payOn(provider.sessions[0], {
        amount_total: null,
        total_details: null,
        currency: null,
      });
      expect(db.transactions[0]).toMatchObject({
        amount: 0,
        vatCents: 0,
        currency: 'EUR',
      });
      expect(db.payments[0]).toMatchObject({
        status: 'NOT_APPLIED',
        refundBudgetCents: 0,
        closedAt: expect.any(Date),
      });
    });

    it('tells staff when no VAT was charged, for them to check the address', async () => {
      await payments.pay(owner, ready().id, {
        ...input,
        address: { ...address, postalCode: '35001' },
      });
      await payOn(provider.sessions[0], {
        amount_total: 5000,
        total_details: { amount_tax: 0 },
      });
      expect(db.payments[0]).toMatchObject({
        status: 'PAID',
        vatCents: 0,
        billingPostalCode: '35001',
      });
      expect(alerts.mock.calls[0][1].description).toContain('without VAT (ES)');
    });

    it.each(['35001', '38001', '51001', '52001'])(
      'says on the invoice of a company of %s that it declares the tax of its territory',
      async (postalCode) => {
        await payments.pay(owner, ready().id, {
          ...input,
          address: { ...address, postalCode },
        });
        expect(
          provider.sessions[0].params.invoice_creation.invoice_data.footer,
        ).toBe(
          'Operación no sujeta al IVA (artículo 69 de la Ley 37/1992). Inversión del sujeto pasivo: el cliente declara el impuesto de su territorio (IGIC o IPSI).',
        );
      },
    );

    it('says nothing of it on any other invoice', async () => {
      await payments.pay(owner, ready().id, input);
      expect(
        provider.sessions[0].params.invoice_creation.invoice_data,
      ).not.toHaveProperty('footer');
    });

    it('gives its invoice to its owner only', async () => {
      const { campaign, session } = await paid();
      const [payment] = db.payments;
      await expect(
        payments.invoice(owner, campaign.id, payment.id),
      ).rejects.toEqual(failsWith('AD_INVOICE_NOT_READY'));
      Object.assign(session, {
        invoice: { hosted_invoice_url: 'https://pay.example/invoice' },
      });
      expect(await payments.invoice(owner, campaign.id, payment.id)).toEqual({
        url: 'https://pay.example/invoice',
      });
      for (const other of [stranger, member]) {
        await expect(
          payments.invoice(other, campaign.id, payment.id),
        ).rejects.toEqual(failsWith('AD_PAYMENT_NOT_FOUND'));
      }
    });
  });

  describe('what a campaign did not spend', () => {
    const paymentRow = () => db.payments[0];
    const refundRows = () =>
      db.transactions.filter((one) => (one.amount as number) < 0);

    it('is given back with its VAT and a credit note when its owner cancels it', async () => {
      const { campaign, session } = await paid();
      Object.assign(campaign, { spentCents: 1200 });

      const view = await payments.cancel(owner, campaign.id);

      expect(view.status).toBe('CANCELLED');
      expect(view.payments[0].refund).toEqual({
        status: 'MADE',
        budgetCents: 3800,
        totalCents: 4598,
        hasCreditNote: true,
      });
      expect(provider.refundWithCreditNote).toHaveBeenCalledWith({
        checkoutSessionId: session.id,
        amountBeforeTaxCents: 3800,
        memo: expect.any(String),
        idempotencyKey: `ad-refund-${paymentRow().id}-0`,
        metadata: { adPaymentId: paymentRow().id, type: 'ad-unspent' },
        oncePer: 'adPaymentId',
      });
      expect(refundRows()).toEqual([
        expect.objectContaining({
          type: 'AD_CAMPAIGN_PAYMENT',
          status: 'REFUNDED',
          amount: -4598,
          vatCents: -798,
          currency: 'EUR',
          senderId: 'ana',
          adPaymentId: paymentRow().id,
          stripePaymentIntentId: 're_1',
        }),
      ]);
      expect(
        await payments.creditNote(owner, campaign.id, paymentRow().id),
      ).toEqual({ url: 'https://pay.example/cn_1.pdf' });
    });

    it('is given back once, whoever asks', async () => {
      const { campaign } = await paid();
      const answers = await Promise.allSettled([
        payments.cancel(owner, campaign.id),
        payments.cancel(owner, campaign.id),
        refunds.refundWhatIsDue(),
      ]);
      await refunds.refundWhatIsDue();
      expect(answers.filter((one) => one.status === 'rejected')).toEqual([
        expect.objectContaining({
          reason: failsWith('AD_CAMPAIGN_NOT_RUNNING'),
        }),
      ]);
      expect(provider.refundWithCreditNote).toHaveBeenCalledTimes(1);
      expect(refundRows()).toHaveLength(1);
    });

    it('is not for somebody else to cancel, nor for a draft', async () => {
      const { campaign } = await paid();
      for (const other of [stranger, member]) {
        await expect(payments.cancel(other, campaign.id)).rejects.toEqual(
          failsWith('AD_CAMPAIGN_NOT_FOUND'),
        );
        await expect(
          payments.creditNote(other, campaign.id, paymentRow().id),
        ).rejects.toEqual(failsWith('AD_PAYMENT_NOT_FOUND'));
      }
      await expect(
        payments.creditNote(owner, campaign.id, paymentRow().id),
      ).rejects.toEqual(failsWith('AD_INVOICE_NOT_READY'));
      await expect(payments.cancel(owner, ready().id)).rejects.toEqual(
        failsWith('AD_CAMPAIGN_NOT_RUNNING'),
      );
      expect(campaign.status).toBe('IN_REVIEW');
    });

    it('is given back the day after its last day, reviewed or not', async () => {
      const { campaign } = await paid();
      vi.setSystemTime(new Date('2026-03-19T23:59Z'));
      await refunds.refundWhatIsDue();
      expect(campaign.status).toBe('IN_REVIEW');

      vi.setSystemTime(new Date('2026-03-20T00:01Z'));
      await refunds.refundWhatIsDue();
      expect(campaign.status).toBe('COMPLETED');
      expect(refundRows()).toHaveLength(1);
    });

    it('is given back when staff rejected it, and nothing when all was spent', async () => {
      const { campaign } = await paid();
      Object.assign(campaign, { status: 'REJECTED', spentCents: 5000 });
      await refunds.refundWhatIsDue();
      expect(provider.refundWithCreditNote).not.toHaveBeenCalled();
      expect(paymentRow()).toMatchObject({
        refundBudgetCents: 0,
        closedAt: expect.any(Date),
      });
      expect(
        (await campaigns.get(owner, campaign.id)).payments[0].refund,
      ).toBeNull();
    });

    it('takes what was not spent from the last payment first', async () => {
      const { campaign } = await paid();
      db.payments.push({
        ...paymentRow(),
        id: 'later',
        createdAt: new Date(Date.now() + 1000),
        budgetCents: 2000,
      });
      Object.assign(campaign, { spentCents: 4000 });
      await payments.cancel(owner, campaign.id);
      expect(db.payments.map((one) => [one.id, one.refundBudgetCents])).toEqual(
        [
          [paymentRow().id, 1000],
          ['later', 2000],
        ],
      );
      expect(refundRows().map((one) => one.amount)).toEqual(
        expect.arrayContaining([-1210, -2420]),
      );
    });

    it('waits while the bank disputes the payment, and is given back once it is won', async () => {
      const { campaign, session } = await paid();
      await dispute(session, 'needs_response');
      await payments.cancel(owner, campaign.id);
      await refunds.refundWhatIsDue();
      expect(provider.refundWithCreditNote).not.toHaveBeenCalled();
      expect(
        (await campaigns.get(owner, campaign.id)).payments[0].refund,
      ).toMatchObject({ status: 'DUE', totalCents: null });
      expect(paymentRow().refundAttempts).toBeNull();

      await dispute(session, 'won');
      await refunds.refundWhatIsDue();
      expect(refundRows()).toHaveLength(1);
    });

    it('is not given back again when the bank took it back', async () => {
      const { campaign, session } = await paid();
      await dispute(session, 'lost');
      await refunds.refundWhatIsDue();
      expect(campaign.status).toBe('CANCELLED');
      expect(provider.refundWithCreditNote).not.toHaveBeenCalled();
      expect(paymentRow().closedAt).toEqual(expect.any(Date));
    });

    it('is left to staff, told once, when the bank took back only a part', async () => {
      const { campaign, session } = await paid();
      await dispute(session, 'lost', 'dp_1', 1000);
      await dispute(session, 'lost', 'dp_1', 1000);
      await refunds.refundWhatIsDue();
      expect(campaign.status).toBe('CANCELLED');
      expect(provider.refundWithCreditNote).not.toHaveBeenCalled();
      expect(paymentRow()).toMatchObject({
        closedAt: null,
        refundSkippedReason: 'disputed_in_part',
      });
      expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
      expect(Sentry.captureMessage).toHaveBeenCalledWith(
        expect.stringContaining(`ad-payment ${paymentRow().id}`),
        expect.anything(),
      );
    });

    it('asks staff for nothing when the bank took back a part of one spent whole', async () => {
      const { campaign, session } = await paid();
      Object.assign(campaign, { spentCents: 5000 });
      await dispute(session, 'lost', 'dp_1', 1000);
      expect(campaign.status).toBe('CANCELLED');
      expect(paymentRow()).toMatchObject({
        refundBudgetCents: 0,
        closedAt: expect.any(Date),
      });
      expect(Sentry.captureMessage).not.toHaveBeenCalled();
    });

    it('asks staff for nothing when they had given back by hand what was not spent', async () => {
      const { campaign, session } = await paid();
      Object.assign(campaign, { spentCents: 2000 });
      // 3000 not spent, with its VAT.
      Object.assign(db.transactions[0], { refundedCents: 3630 });
      await dispute(session, 'lost', 'dp_1', 1000);
      expect(paymentRow()).toMatchObject({
        refundBudgetCents: 3000,
        refundedCents: 3630,
        // Nor does it wait in their list.
        closedAt: expect.any(Date),
      });
      expect(Sentry.captureMessage).not.toHaveBeenCalled();
    });

    it.each([
      ['is given back', 0, 1],
      ['is not given back twice', 6050, 0],
    ])(
      'what it did not spend %s when the bank decides for us after taking it all back',
      async (_case, refundedCents, times) => {
        const { campaign, session } = await paid();
        Object.assign(campaign, { spentCents: 1000 });
        await dispute(session, 'lost');
        await refunds.refundWhatIsDue();
        expect(provider.refundWithCreditNote).not.toHaveBeenCalled();

        Object.assign(db.transactions[0], { refundedCents });
        await dispute(session, 'won');
        await refunds.refundWhatIsDue();
        expect(provider.refundWithCreditNote).toHaveBeenCalledTimes(times);
        if (times) {
          expect(provider.refundWithCreditNote).toHaveBeenCalledWith(
            expect.objectContaining({ amountBeforeTaxCents: 4000 }),
          );
        }
      },
    );

    it('is left to staff when the bank decides for us and they had settled a part', async () => {
      const { campaign, session } = await paid();
      Object.assign(campaign, { spentCents: 1000 });
      await dispute(session, 'lost');
      Object.assign(paymentRow(), { refundWaivedCents: 100 });
      await dispute(session, 'won');
      await refunds.refundWhatIsDue();
      expect(provider.refundWithCreditNote).not.toHaveBeenCalled();
      expect(paymentRow()).toMatchObject({
        closedAt: null,
        refundSkippedAt: expect.any(Date),
      });
    });

    it('is left to staff when the bank decides for us and they had sent a part', async () => {
      const { campaign, session } = await paid();
      Object.assign(campaign, { spentCents: 1000 });
      await dispute(session, 'lost');
      db.transactions.push({
        ...db.transactions[0],
        id: 'transfer',
        amount: -2000,
        status: 'REFUNDED',
        promotionId: null,
        stripePaymentIntentId: null,
      });
      await dispute(session, 'won');
      await refunds.refundWhatIsDue();
      expect(provider.refundWithCreditNote).not.toHaveBeenCalled();
      expect(paymentRow()).toMatchObject({
        closedAt: null,
        refundSkippedAt: expect.any(Date),
        refundSkippedReason: 'refund_failed',
      });
      expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
    });

    it('is due again when what stopped it was a dispute now won', async () => {
      const { campaign, session } = await paid();
      await dispute(session, 'needs_response');
      await payments.cancel(owner, campaign.id);
      Object.assign(paymentRow(), {
        refundAttempts: 48,
        refundSkippedAt: new Date(),
        refundSkippedReason: 'StripeInvalidRequestError: charge_disputed',
      });
      await dispute(session, 'won');
      await refunds.refundWhatIsDue();
      expect(refundRows()).toHaveLength(1);
    });

    // The next time the job runs.
    const later = async () => {
      vi.setSystemTime(Date.now() + 30 * 60_000);
      await refunds.refundWhatIsDue();
    };

    describe('when the provider', () => {
      const given = {
        creditNoteId: 'cn_9',
        refundId: 're_9',
        status: 'succeeded',
        totalCents: 6050,
        vatCents: 1050,
        currency: 'eur',
      };
      const cancelled = async () => {
        const { campaign } = await paid();
        await payments.cancel(owner, campaign.id);
        return campaign;
      };

      it('fails, is tried again, and left to staff after a day', async () => {
        provider.refundWithCreditNote.mockRejectedValue(new Error('no answer'));
        await cancelled();
        expect(paymentRow()).toMatchObject({
          refundAttempts: 1,
          refundSkippedAt: null,
        });
        // What was asked for may still be under way: not asked again at once.
        await refunds.refundWhatIsDue();
        expect(provider.refundWithCreditNote).toHaveBeenCalledTimes(1);
        for (let i = 0; i < 50; i++) await later();
        // Each try is a new one for the provider, not the answer of the last.
        const keys = provider.refundWithCreditNote.mock.calls.map(
          ([asked]) => asked.idempotencyKey,
        );
        expect(new Set(keys).size).toBe(48);
        expect(provider.refundWithCreditNote).toHaveBeenCalledTimes(48);
        expect(paymentRow().refundSkippedReason).toBe('unknown');
        expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
      });

      it.each([
        [
          'refuses it for good',
          { type: 'StripeInvalidRequestError', code: 'charge_too_old' },
          'StripeInvalidRequestError: charge_too_old',
        ],
        [
          'has a part of it given back by hand',
          new RefundedOutsideError('pi_1', 're_9'),
          'refunded_outside',
        ],
      ])('%s, is left to staff at once', async (_case, error, reason) => {
        provider.refundWithCreditNote.mockRejectedValue(error);
        const campaign = await cancelled();
        await refunds.refundWhatIsDue();
        expect(
          (await campaigns.get(owner, campaign.id)).payments[0].refund,
        ).toMatchObject({ status: 'BY_HAND', totalCents: null });
        expect(provider.refundWithCreditNote).toHaveBeenCalledTimes(1);
        expect(paymentRow()).toMatchObject({
          closedAt: null,
          refundSkippedReason: reason,
        });
        expect(Sentry.captureMessage).toHaveBeenCalledTimes(1);
      });

      it('has all of it given back by hand, owes nothing more', async () => {
        provider.refundWithCreditNote.mockRejectedValue(
          new RefundedOutsideError('pi_1', 're_9', true),
        );
        const campaign = await cancelled();
        expect(paymentRow().closedAt).toEqual(expect.any(Date));
        expect(Sentry.captureMessage).not.toHaveBeenCalled();
        expect(
          (await campaigns.get(owner, campaign.id)).payments[0].refund,
        ).toBeNull();
      });

      it('has not given it back yet, says so until it does', async () => {
        provider.refundWithCreditNote.mockImplementationOnce(async () => ({
          ...given,
          status: 'pending',
        }));
        const campaign = await cancelled();
        const refund = async () =>
          (await campaigns.get(owner, campaign.id)).payments[0].refund;
        expect(refundRows()).toHaveLength(0);
        expect(await refund()).toMatchObject({
          status: 'DUE',
          totalCents: null,
          hasCreditNote: true,
        });
        expect(paymentRow().refundAttempts).toBeNull();

        provider.refundWithCreditNote.mockResolvedValueOnce(given);
        await refunds.refundWhatIsDue();
        expect(refundRows()).toHaveLength(1);
        expect(await refund()).toMatchObject({ status: 'MADE' });
      });

      it('says later that it failed, is left to staff', async () => {
        provider.refundWithCreditNote
          .mockResolvedValueOnce({ ...given, status: 'pending' })
          .mockResolvedValueOnce({ ...given, status: 'failed' });
        await cancelled();
        await refunds.refundWhatIsDue();
        expect(refundRows()).toHaveLength(0);
        expect(paymentRow().refundSkippedReason).toBe('refund_failed');
      });

      it('gave it back by hand after it was left to staff, nothing more is owed', async () => {
        provider.refundWithCreditNote.mockRejectedValue({
          type: 'StripeCardError',
        });
        await cancelled();
        expect(paymentRow().closedAt).toBeNull();
        await events.refunds.handleChargeRefunded({
          payment_intent: `pi_${provider.sessions[0].id}`,
          amount: 6050,
          amount_refunded: 6050,
        });
        expect(paymentRow().closedAt).toEqual(expect.any(Date));
      });

      it('tells of our own refund before it is written down, does not close it without its credit note', async () => {
        provider.refundWithCreditNote.mockImplementationOnce(async () => {
          await events.refunds.handleChargeRefunded({
            payment_intent: `pi_${provider.sessions[0].id}`,
            amount: 6050,
            amount_refunded: 6050,
          });
          throw new Error('no answer');
        });
        await cancelled();
        expect(paymentRow().closedAt).toBeNull();
        provider.refundWithCreditNote.mockResolvedValueOnce(given);
        await later();
        expect(paymentRow().creditNoteId).toBe('cn_9');
      });

      it('could not give it back to the card, is left to staff', async () => {
        provider.refundWithCreditNote.mockResolvedValue({ status: 'failed' });
        await cancelled();
        expect(refundRows()).toHaveLength(0);
        expect(paymentRow().refundSkippedReason).toBe('refund_failed');
      });
    });

    describe('fails at the bank after it was asked for', () => {
      const fails = (failure_reason: string, id = 're_9') =>
        events.refunds.handleRefundFailed(
          {
            id,
            payment_intent: `pi_${provider.sessions[0].id}`,
            metadata: {},
            failure_reason,
          },
          async () => ({ refundedCents: 0, someFailed: true }),
        );
      const STOPPED = 'charge_for_pending_refund_disputed';
      const given = (status: string, isStopped = false) => ({
        creditNoteId: 'cn_9',
        refundId: 're_9',
        status,
        isStopped,
        totalCents: 6050,
        vatCents: 1050,
        currency: 'eur',
      });
      const refunded = async (status: string) => {
        provider.refundWithCreditNote
          .mockResolvedValueOnce(given(status))
          .mockResolvedValue(given('failed'));
        const { campaign, session } = await paid();
        await payments.cancel(owner, campaign.id);
        return { campaign, session };
      };
      const told = () => vi.mocked(Sentry.captureMessage).mock.calls.length;

      it.each(['succeeded', 'pending'])(
        'is owed again and left to staff, told once, from %s',
        async (status) => {
          const { campaign } = await refunded(status);
          await fails('declined');
          await fails('declined');
          await refunds.refundWhatIsDue();
          expect(told()).toBe(1);
          expect(paymentRow()).toMatchObject({
            closedAt: null,
            refundSkippedReason: 'refund_failed',
          });
          expect(
            (await campaigns.get(owner, campaign.id)).payments[0].refund,
          ).toMatchObject({ status: 'BY_HAND', totalCents: null });
        },
      );

      it('is not told again when the job found it first', async () => {
        await refunded('pending');
        await refunds.refundWhatIsDue();
        await fails('declined');
        expect(told()).toBe(1);
      });

      it('is told once when it failed as soon as it was asked for', async () => {
        const { campaign } = await refunded('failed');
        await fails('declined');
        expect(told()).toBe(1);
        expect(
          (await campaigns.get(owner, campaign.id)).payments[0].refund,
        ).toMatchObject({ status: 'BY_HAND', hasCreditNote: true });
      });

      it('is told once when the notice comes before ours is written down', async () => {
        const { campaign } = await paid();
        provider.refundWithCreditNote
          .mockImplementationOnce(async () => {
            await fails('declined');
            return given('pending');
          })
          .mockResolvedValue(given('failed'));
        await payments.cancel(owner, campaign.id);
        expect(told()).toBe(0);
        await later();
        expect(told()).toBe(1);
        expect(paymentRow().refundSkippedReason).toBe('refund_failed');
      });

      it('is told when the one staff made by hand instead fails too', async () => {
        await refunded('failed');
        expect(told()).toBe(1);
        await fails('declined', 're_by_hand');
        expect(told()).toBe(2);
        expect(Sentry.captureMessage).toHaveBeenLastCalledWith(
          expect.stringContaining('Refund re_by_hand failed'),
          expect.anything(),
        );
      });

      it.each([
        ['after ours failed', true],
        ['when ours was never made', false],
      ])(
        'is owed again when it was all of it, made by hand %s',
        async (_, isOursMade) => {
          const { campaign, session } = isOursMade
            ? await refunded('failed')
            : await paid();
          await events.refunds.handleChargeRefunded({
            payment_intent: `pi_${session.id}`,
            amount: 6050,
            amount_refunded: 6050,
          });
          expect(paymentRow().closedAt).toEqual(expect.any(Date));
          const before = told();

          await fails('declined', 're_by_hand');
          await later();
          expect(told()).toBe(before + 1);
          expect(paymentRow().closedAt).toBeNull();
          expect(
            (await campaigns.get(owner, campaign.id)).payments[0].refund,
          ).toMatchObject({ status: 'BY_HAND', budgetCents: 5000 });
          expect(refundRows()).toHaveLength(0);
        },
      );

      it('changes nothing when it was one made by hand of a payment spent whole', async () => {
        const { campaign } = await paid();
        Object.assign(campaign, { spentCents: 5000 });
        await payments.cancel(owner, campaign.id);
        await fails('declined', 're_by_hand');
        expect(told()).toBe(1);
        expect(paymentRow().closedAt).toEqual(expect.any(Date));
      });

      it('leaves ours on its way when it was one made by hand', async () => {
        await refunded('pending');
        await fails('declined', 're_by_hand');
        expect(told()).toBe(1);
        expect(paymentRow().refundSkippedAt).toBeNull();

        provider.refundWithCreditNote.mockResolvedValue(given('succeeded'));
        await later();
        expect(refundRows()).toHaveLength(1);
      });

      it('because of a dispute, is never asked of staff while the dispute is open', async () => {
        const { session } = await refunded('pending');
        provider.refundWithCreditNote.mockResolvedValue(given('failed', true));
        // Given back whole as far as the provider said until now.
        await events.refunds.handleChargeRefunded({
          payment_intent: `pi_${session.id}`,
          amount: 6050,
          amount_refunded: 6050,
        });
        await dispute(session, 'needs_response');
        await later();
        expect(told()).toBe(0);
        await fails(STOPPED);
        await later();
        expect(told()).toBe(1);
        expect(Sentry.captureMessage).toHaveBeenLastCalledWith(
          expect.stringContaining('never refund it besides'),
          expect.anything(),
        );

        await dispute(session, 'won');
        await later();
        await later();
        expect(told()).toBe(2);
        expect(paymentRow().refundSkippedReason).toBe('refund_failed');
      });

      it('because of a dispute not told yet, says so to staff', async () => {
        await refunded('pending');
        provider.refundWithCreditNote.mockResolvedValue(given('failed', true));
        await later();
        await fails(STOPPED);
        expect(told()).toBe(1);
        expect(Sentry.captureMessage).toHaveBeenCalledWith(
          expect.stringContaining('never refund it besides'),
          expect.anything(),
        );
      });

      it.each(['declined', STOPPED])(
        'after the bank took back all of the payment, is owed to nobody: %s',
        async (reason) => {
          const { session } = await refunded('succeeded');
          await dispute(session, 'lost');
          await fails(reason);
          await later();
          expect(told()).toBe(0);
          expect(paymentRow()).toMatchObject({
            closedAt: expect.any(Date),
            refundSkippedAt: null,
            // The bank gave it back, not this refund.
            refundedCents: null,
          });
        },
      );

      it('is told, and changes nothing, when it is another one made by hand', async () => {
        const { campaign } = await paid();
        await fails('declined', 're_by_hand');
        expect(told()).toBe(1);
        expect(campaign.status).toBe('IN_REVIEW');
        expect(paymentRow().refundSkippedAt).toBeNull();
      });

      it('because of a dispute, staff make it once the dispute is won', async () => {
        const { session } = await refunded('succeeded');
        await dispute(session, 'needs_response');
        await fails(STOPPED);
        expect(Sentry.captureMessage).toHaveBeenLastCalledWith(
          expect.stringContaining('never refund it besides'),
          expect.anything(),
        );

        await dispute(session, 'won');
        await refunds.refundWhatIsDue();
        expect(told()).toBe(2);
        expect(Sentry.captureMessage).toHaveBeenLastCalledWith(
          expect.stringMatching(/staff must refund it$/),
          expect.anything(),
        );
      });

      it('because of a dispute won before it is known, is left to staff once', async () => {
        const { session } = await refunded('succeeded');
        await dispute(session, 'needs_response');
        await dispute(session, 'won');
        await fails(STOPPED);
        expect(told()).toBe(0);
        await refunds.refundWhatIsDue();
        expect(told()).toBe(1);
        expect(paymentRow().refundSkippedReason).toBe('refund_failed');
      });

      it.each([
        ['a part of the payment', 1000, null, 'disputed_in_part'],
        ['all of the payment', 6050, expect.any(Date), expect.anything()],
      ])(
        'because of a dispute that takes back %s, is settled with it',
        async (_, cents, closedAt, refundSkippedReason) => {
          const { session } = await refunded('succeeded');
          await dispute(session, 'needs_response', 'dp_1', cents);
          await fails(STOPPED);
          await dispute(session, 'lost', 'dp_1', cents);
          expect(paymentRow()).toMatchObject({ closedAt, refundSkippedReason });
          expect(provider.refundWithCreditNote).toHaveBeenCalledTimes(1);
        },
      );
    });

    it('is written down later when the server stopped after giving it back', async () => {
      const { campaign } = await paid();
      const create = vi
        .spyOn(refunds as unknown as { record: () => Promise<void> }, 'record')
        .mockRejectedValueOnce(new Error('db down'));
      await payments.cancel(owner, campaign.id);
      expect(refundRows()).toHaveLength(0);
      // Held by the try that stopped, until its time is over.
      await refunds.refundWhatIsDue();
      expect(create).toHaveBeenCalledTimes(1);

      vi.setSystemTime(Date.now() + 11 * 60_000);
      await refunds.refundWhatIsDue();
      expect(refundRows()).toHaveLength(1);
      expect(provider.notes).toHaveLength(1);
      expect(paymentRow().creditNoteId).toBe('cn_1');
    });

    it('is given back also after the account is erased', async () => {
      const { campaign } = await paid();
      Object.assign(campaign, { spentCents: 1000 });
      const prisma = db.prisma();
      await prisma.$transaction(async (tx: any) => {
        await endAdCampaignsOf(tx, 'ana');
        // Already on nobody's account when the erasure starts.
        expect(paymentRow()).toMatchObject({ campaignId: null, userId: null });
        await tx.adCampaign.deleteMany({ where: { profileId: 'shop' } });
      });
      await refunds.refundWhatIsDue();
      expect(paymentRow()).toMatchObject({
        campaignId: null,
        refundBudgetCents: 4000,
        refundedCents: 4840,
      });
    });

    it('is given back whole when it was paid at the moment the account was erased', async () => {
      await payments.pay(owner, ready().id, input);
      await Promise.all([
        payOn(provider.sessions[0]),
        db.prisma().$transaction(async (tx: any) => {
          await endAdCampaignsOf(tx, 'ana');
          await tx.adCampaign.deleteMany({ where: { profileId: 'shop' } });
        }),
      ]);
      expect(paymentRow().campaignId).toBeNull();
      await refunds.refundWhatIsDue();
      expect(paymentRow().refundedCents).toBe(6050);
    });

    it('is counted from the last time it was paid', async () => {
      const campaign = ready({ spentCents: 3000 });
      const adSet = db.adSets.find(
        ({ campaignId }) => campaignId === campaign.id,
      );
      Object.assign(adSet ?? {}, {
        viewCount: 6001,
        spentCents: 3000,
        spendDay: new Date('2026-03-10'),
        spentTodayCents: 700,
      });
      await payments.pay(owner, campaign.id, input);
      await payOn(provider.sessions[0]);
      expect(adSet).toMatchObject({
        viewCount: 0,
        spentCents: 0,
        spendDay: null,
        spentTodayCents: 0,
      });
      await payments.cancel(owner, campaign.id);
      expect(paymentRow().refundBudgetCents).toBe(5000);
    });

    it.each([
      ['lost', 'CANCELLED', 0],
      ['won', 'CANCELLED', 1],
    ])(
      'follows a dispute %s whose notice changed nothing',
      async (status, ended, given) => {
        const { campaign, session } = await paid();
        await dispute(session, 'needs_response');
        if (status === 'won') await payments.cancel(owner, campaign.id);
        db.disputes[0].status = status;
        await events.disputes.applyMissedDisputes();
        await refunds.refundWhatIsDue();
        expect(campaign.status).toBe(ended);
        expect(refundRows()).toHaveLength(given);
        expect(paymentRow().closedAt).toEqual(expect.any(Date));
      },
    );

    it('keeps the others going when one campaign cannot be closed', async () => {
      const first = await paid();
      first.campaign.status = 'CANCELLED';
      const second = await paid();
      second.campaign.status = 'CANCELLED';
      const prisma = db.prisma();
      const transaction = vi
        .fn(prisma.$transaction)
        .mockRejectedValueOnce(new Error('db down'));
      const job = new AdRefundsService(
        { ...prisma, $transaction: transaction } as never,
        provider as never,
      );
      await job.refundWhatIsDue();
      expect(refundRows()).toHaveLength(1);
      await job.refundWhatIsDue();
      expect(refundRows()).toHaveLength(2);
    });
  });

  describe('a dispute', () => {
    it('won while an older notice of it is being applied, stays won', async () => {
      const { campaign, session } = await paid();
      const turns = async (count: number) => {
        for (let i = 0; i < count; i++) {
          await new Promise((resolve) => setImmediate(resolve));
        }
      };
      // The older one has read its state, and is slow to write it.
      const slow = events.disputes as unknown as {
        disputesOf: () => Promise<unknown>;
      };
      const disputesOf = slow.disputesOf.bind(slow) as () => Promise<unknown>;
      let reading = false;
      vi.spyOn(slow, 'disputesOf').mockImplementationOnce(async (...args) => {
        reading = true;
        await turns(50);
        return disputesOf(...args);
      });
      const older = dispute(session, 'needs_response');
      while (!reading) await turns(1);
      await Promise.all([older, dispute(session, 'won')]);
      expect(campaign.disputedAt).toBeNull();
      expect(db.transactions[0].status).toBe('COMPLETED');
    });

    it('stops the campaign and any other purchase, until it is won', async () => {
      const { campaign, session } = await paid();
      await dispute(session, 'needs_response');
      expect(await campaigns.get(owner, campaign.id)).toMatchObject({
        status: 'IN_REVIEW',
        disputed: true,
      });
      const next = ready();
      await expect(payments.pay(owner, next.id, input)).rejects.toEqual(
        failsWith('AD_PAYMENT_DISPUTED'),
      );

      await dispute(session, 'won');
      expect((await campaigns.get(owner, campaign.id)).disputed).toBe(false);
      await payments.pay(owner, next.id, input);
    });

    it('goes on stopping the campaign, and holding its money, while another of its payment is open', async () => {
      const { campaign, session } = await paid();
      await dispute(session, 'needs_response');
      await dispute(session, 'needs_response', 'dp_2');

      await dispute(session, 'won');
      expect((await campaigns.get(owner, campaign.id)).disputed).toBe(true);
      expect(db.transactions[0].status).toBe('DISPUTED');

      await dispute(session, 'won', 'dp_2');
      expect((await campaigns.get(owner, campaign.id)).disputed).toBe(false);
      expect(db.transactions[0].status).toBe('COMPLETED');
    });

    it('is told of the payment it is about, also once it is lost', async () => {
      const { campaign, session } = await paid();
      const told = async () =>
        (await campaigns.get(owner, campaign.id)).payments.map(
          (payment) => payment.dispute,
        );
      expect(await told()).toEqual([null]);
      // Only asked about: no dispute yet.
      await dispute(session, 'warning_needs_response', 'dp_0');
      expect(await told()).toEqual([null]);
      await dispute(session, 'needs_response');
      await dispute(session, 'needs_response', 'dp_2');
      expect(await told()).toEqual(['OPEN']);
      // One lost, the other still holds what is due.
      await dispute(session, 'lost');
      expect(await told()).toEqual(['OPEN']);
      await dispute(session, 'won', 'dp_2');
      expect(await told()).toEqual(['LOST']);
    });

    it('lost, ends the campaign and still stops any other purchase', async () => {
      const { campaign, session } = await paid();
      await dispute(session, 'needs_response');
      await dispute(session, 'lost');
      expect(await campaigns.get(owner, campaign.id)).toMatchObject({
        status: 'CANCELLED',
        disputed: true,
      });
      await expect(payments.pay(owner, ready().id, input)).rejects.toEqual(
        failsWith('AD_PAYMENT_DISPUTED'),
      );
    });

    it.each([
      [6050, { status: 'REFUNDED', takenBackCents: 6050 }],
      [1000, { status: 'COMPLETED', takenBackCents: 1000 }],
    ])(
      'lost by %i, leaves in the ledger what the bank did not take, and ends the campaign',
      async (cents, line) => {
        const { campaign, session } = await paid();
        await dispute(session, 'needs_response', 'dp_1', cents);
        await dispute(session, 'lost', 'dp_1', cents);
        expect(db.transactions[0]).toMatchObject(line);
        expect(campaign.status).toBe('CANCELLED');
      },
    );

    it('lost and settled by staff, lets the person buy again', async () => {
      const { session } = await paid();
      await dispute(session, 'lost');
      db.disputes[0].settledAt = new Date();
      await expect(payments.pay(owner, ready().id, input)).resolves.toEqual(
        expect.objectContaining({ paymentId: expect.any(String) }),
      );
    });

    it('stops a purchase whose page was already open', async () => {
      const first = ready();
      await payments.pay(owner, first.id, input);
      const second = ready();
      await payments.pay(owner, second.id, input);
      const [one, two] = provider.sessions;
      await payOn(one);
      await dispute(one, 'needs_response');
      await payOn(two);
      expect(second.status).toBe('DRAFT');
      expect(db.payments.map((payment) => payment.status)).toEqual([
        'PAID',
        'NOT_APPLIED',
      ]);
    });

    it('settled with a refund before it counted, stops nothing', async () => {
      const { campaign, session } = await paid();
      await dispute(session, 'needs_response');
      await dispute(session, 'prevented');
      expect((await campaigns.get(owner, campaign.id)).disputed).toBe(false);
      expect(db.transactions[0].status).toBe('COMPLETED');
      await payments.pay(owner, ready().id, input);
    });

    it('stops nothing while it is only an inquiry of the bank', async () => {
      const { campaign, session } = await paid();
      await dispute(session, 'warning_needs_response');
      expect((await campaigns.get(owner, campaign.id)).disputed).toBe(false);
    });

    it('of somebody else, or of another kind of payment, stops nobody', async () => {
      const { session } = await paid();
      await dispute(session, 'needs_response');
      db.transactions[0].senderId = 'eva';
      await payments.pay(owner, ready().id, input);
      db.transactions[0].senderId = 'ana';
      db.transactions[0].type = 'PROMOTION_PAYMENT';
      await payments.pay(owner, ready().id, input);
    });

    it('told before the payment, applies once it is recorded', async () => {
      const campaign = ready();
      await payments.pay(owner, campaign.id, input);
      await dispute(provider.sessions[0], 'needs_response');
      await payOn(provider.sessions[0]);
      expect((await campaigns.get(owner, campaign.id)).disputed).toBe(true);
    });
  });

  describe('a larger budget once it is paid', () => {
    const wants = (campaign: { id: string }, budgetCents: number) => ({
      ...input,
      adSets: [{ id: setOf(campaign).id, budgetCents }],
    });
    const setOf = (campaign: { id: string }) =>
      db.adSets.find((one) => one.campaignId === campaign.id) as FakeAdSet;
    const lastPage = () => provider.sessions[provider.sessions.length - 1];
    // Running, and halfway through its ten days: five are left.
    const running = async () => {
      const { campaign, session } = await paid();
      campaign.status = 'ACTIVE';
      for (const ad of db.ads) ad.reviewStatus = 'APPROVED';
      vi.setSystemTime(new Date('2026-03-15T12:00Z'));
      return { campaign, first: session };
    };
    const raised = async (change: object = {}) => {
      const { campaign, first } = await running();
      await payments.raiseBudget(owner, campaign.id, wants(campaign, 800));
      const second = lastPage();
      await payOn(second, change);
      return { campaign, first, second };
    };

    it('charges a daily one for the days left, and changes nothing until it is paid', async () => {
      const { campaign } = await running();
      Object.assign(campaign, { spentCents: 2000 });
      const checkout = await payments.raiseBudget(
        owner,
        campaign.id,
        wants(campaign, 800),
      );

      const page = lastPage();
      expect(checkout.url).toBe(page.url);
      const [line] = page.params.line_items;
      expect(line.price_data).toMatchObject({
        unit_amount: 1500,
        tax_behavior: 'exclusive',
      });
      expect(line.price_data.product_data.description).toContain(
        'Ampliación de presupuesto',
      );
      expect(page.params.invoice_creation.enabled).toBe(true);
      expect(await campaigns.get(owner, campaign.id)).toMatchObject({
        status: 'ACTIVE',
        beingPaid: true,
        costCents: 5000,
        adSets: [{ budgetCents: 500 }],
      });

      await payOn(page);
      await payOn(page);

      const view = await campaigns.get(owner, campaign.id);
      expect(view).toMatchObject({
        status: 'ACTIVE',
        beingPaid: false,
        costCents: 6500,
        adSets: [{ budgetCents: 800, costCents: 6500 }],
      });
      expect(view.payments).toMatchObject([
        {
          status: 'PAID',
          budgetCents: 1500,
          raises: [
            { adSetId: setOf(campaign).id, fromCents: 500, toCents: 800 },
          ],
        },
        { status: 'PAID', budgetCents: 5000, raises: [] },
      ]);
      // What it spent goes on counting, and nobody reviews it again.
      expect(campaign.spentCents).toBe(2000);
      expect(db.ads[0].reviewStatus).toBe('APPROVED');
      expect(db.transactions.map((one) => one.amount)).toEqual([6050, 1815]);
    });

    it('charges the days left once the wait for the campaign is over', async () => {
      const { campaign } = await running();
      await waitedInto('2026-03-16', campaign, () =>
        payments.raiseBudget(owner, campaign.id, wants(campaign, 800)),
      );
      expect(lastPage().params.line_items[0].price_data.unit_amount).toBe(1200);
    });

    it('always costs what was paid, however often it grows', async () => {
      const { campaign } = await raised();
      vi.setSystemTime(new Date('2026-03-19T12:00Z'));
      await payments.raiseBudget(owner, campaign.id, wants(campaign, 1000));
      await payOn(lastPage());
      const view = await campaigns.get(owner, campaign.id);
      expect(view.payments.map((one) => one.budgetCents)).toEqual([
        200, 1500, 5000,
      ]);
      expect(view.costCents).toBe(6700);
    });

    it('charges all of what a budget for all the days grows, and one not started for all its days', async () => {
      const total = ready({}, { budgetType: 'TOTAL', budgetCents: 5000 });
      const later = ready({}, { startsOn: new Date('2026-03-18') });
      for (const campaign of [total, later]) {
        await payments.pay(owner, campaign.id, input);
        await payOn(lastPage());
      }
      vi.setSystemTime(new Date('2026-03-15T12:00Z'));
      const asked = async (campaign: { id: string }, cents: number) => {
        await payments.raiseBudget(owner, campaign.id, wants(campaign, cents));
        return lastPage().params.line_items[0].price_data.unit_amount;
      };
      expect(await asked(total, 6000)).toBe(1000);
      expect(await asked(later, 800)).toBe(600);
    });

    it('opens one page at a time, and never takes the same increase twice', async () => {
      const { campaign } = await running();
      const ask = () =>
        payments.raiseBudget(owner, campaign.id, wants(campaign, 800));
      await ask();
      await ask();
      expect(provider.open()).toHaveLength(1);
      // Paid, and its notice never came.
      const page = lastPage();
      Object.assign(page, notice(page), {
        status: 'complete',
        payment_status: 'paid',
      });
      await expect(ask()).rejects.toEqual(failsWith('AD_BUDGET_NOT_RAISED'));
      expect(setOf(campaign).budgetCents).toBe(800);
      expect(provider.open()).toHaveLength(0);
    });

    it('is refused when it does not grow, by too little, or over the limits', async () => {
      const { campaign } = await running();
      const ask = (cents: number) =>
        payments.raiseBudget(owner, campaign.id, wants(campaign, cents));
      for (const [cents, errorCode] of [
        [500, 'AD_BUDGET_NOT_RAISED'],
        [400, 'AD_BUDGET_NOT_RAISED'],
        [519, 'AD_BUDGET_NOT_RAISED'],
        [100_001, 'AD_SET_BUDGET_INVALID'],
      ] as const) {
        await expect(ask(cents)).rejects.toEqual(failsWith(errorCode));
      }
      setOf(campaign).budgetCents = 99_000;
      await expect(ask(100_000)).resolves.toEqual(expect.anything());
      await payments.giveUp(owner, campaign.id);
      db.adSets.push({ ...setOf(campaign), id: 'other', budgetCents: 1000 });
      await expect(ask(100_000)).rejects.toEqual(
        failsWith('AD_CAMPAIGN_COST_OVER_LIMIT'),
      );
      expect(provider.sessions).toHaveLength(2);
    });

    it('is only for one’s own campaign, paid, not over nor disputed, and an ad set of it with days left', async () => {
      const { campaign, first } = await running();
      const wanted = wants(campaign, 800);
      await expect(
        payments.raiseBudget(stranger, campaign.id, wanted),
      ).rejects.toEqual(failsWith('AD_CAMPAIGN_NOT_FOUND'));
      const draft = ready();
      await expect(
        payments.raiseBudget(owner, draft.id, wants(draft, 800)),
      ).rejects.toEqual(failsWith('AD_CAMPAIGN_NOT_RUNNING'));
      await expect(
        payments.raiseBudget(owner, campaign.id, wants(draft, 800)),
      ).rejects.toEqual(failsWith('AD_SET_NOT_FOUND'));
      await dispute(first, 'needs_response');
      await expect(
        payments.raiseBudget(owner, campaign.id, wanted),
      ).rejects.toEqual(failsWith('AD_PAYMENT_DISPUTED'));
      // Stopped by one that no longer keeps the person from buying.
      db.disputes[0].settledAt = new Date();
      await expect(
        payments.raiseBudget(owner, campaign.id, wanted),
      ).rejects.toEqual(failsWith('AD_PAYMENT_DISPUTED'));
      await dispute(first, 'won');
      vi.setSystemTime(new Date('2026-03-20T00:00Z'));
      await expect(
        payments.raiseBudget(owner, campaign.id, wanted),
      ).rejects.toEqual(failsWith('AD_SET_ENDED'));
      expect(provider.sessions).toHaveLength(1);
    });

    it.each([
      ['over', (campaign: FakeCampaign) => (campaign.status = 'COMPLETED')],
      [
        'a draft again',
        (campaign: FakeCampaign) => (campaign.status = 'DRAFT'),
      ],
      [
        'disputed',
        (campaign: FakeCampaign) => (campaign.disputedAt = new Date()),
      ],
      [
        'with another budget',
        (campaign: FakeCampaign) => (setOf(campaign).budgetCents = 600),
      ],
      [
        'past its last day',
        () => vi.setSystemTime(new Date('2026-03-20T00:00Z')),
      ],
    ])(
      'is given back whole when the campaign is %s once it is paid',
      async (_case, happen) => {
        const { campaign } = await running();
        await payments.raiseBudget(owner, campaign.id, wants(campaign, 800));
        happen(campaign);
        const before = { ...setOf(campaign) };
        const { status } = campaign;
        await payOn(lastPage());
        expect(setOf(campaign)).toEqual(before);
        expect(campaign.status).toBe(status);
        expect(db.payments[1]).toMatchObject({
          status: 'NOT_APPLIED',
          refundBudgetCents: 1500,
        });
      },
    );

    it('changes nothing when it was given back before it was recorded', async () => {
      const { campaign } = await running();
      await payments.raiseBudget(owner, campaign.id, wants(campaign, 800));
      await events.payments.handleCheckoutSessionCompleted(
        notice(lastPage()),
        1815,
      );
      expect(campaign.status).toBe('ACTIVE');
      expect(setOf(campaign).budgetCents).toBe(500);
      expect(db.payments[1]).toMatchObject({
        status: 'NOT_APPLIED',
        closedAt: expect.any(Date),
      });
    });

    it('cannot be paid any more once the campaign is cancelled, and one paid already is given back too', async () => {
      const open = await running();
      await payments.raiseBudget(
        owner,
        open.campaign.id,
        wants(open.campaign, 800),
      );
      const page = lastPage();
      await payments.cancel(owner, open.campaign.id);
      expect(page.status).toBe('expired');

      vi.setSystemTime(new Date('2026-03-10T12:00Z'));
      const { campaign } = await running();
      await payments.raiseBudget(owner, campaign.id, wants(campaign, 800));
      const untold = lastPage();
      Object.assign(untold, notice(untold), {
        status: 'complete',
        payment_status: 'paid',
      });
      const view = await payments.cancel(owner, campaign.id);
      expect(
        view.payments.map(({ status, refund }) => [
          status,
          refund?.budgetCents,
        ]),
      ).toEqual([
        ['NOT_APPLIED', 1500],
        ['PAID', 5000],
      ]);
    });

    it('cancels the campaign also while its page cannot be closed', async () => {
      const { campaign } = await running();
      await payments.raiseBudget(owner, campaign.id, wants(campaign, 800));
      provider.expireCheckoutSession = async () => {
        throw new Error('no answer');
      };
      const view = await payments.cancel(owner, campaign.id);
      expect(view.status).toBe('CANCELLED');
      expect(view.payments[1].refund?.status).toBe('MADE');
    });

    it('is given back with the rest of what was not spent, the last payment first', async () => {
      const { campaign } = await raised();
      Object.assign(campaign, { spentCents: 5500 });
      await payments.cancel(owner, campaign.id);
      expect(db.payments.map((one) => one.refundBudgetCents)).toEqual([
        0, 1000,
      ]);
    });

    it('stops the campaign when the bank disputes any of its payments, until it disputes none', async () => {
      const { campaign, first, second } = await raised();
      const stopped = async () =>
        (await campaigns.get(owner, campaign.id)).disputed;
      await dispute(first, 'needs_response');
      expect(await stopped()).toBe(true);
      await dispute(second, 'needs_response', 'dp_2', 1815);
      await dispute(first, 'won');
      expect(await stopped()).toBe(true);
      await dispute(second, 'won', 'dp_2', 1815);
      expect(await stopped()).toBe(false);
      expect(campaign.status).toBe('ACTIVE');
    });

    it.each(['first', 'second'] as const)(
      'ends the campaign when the bank takes back the %s payment',
      async (which) => {
        const made = await raised();
        await dispute(
          made[which],
          'lost',
          'dp_1',
          which === 'first' ? 6050 : 1815,
        );
        expect(made.campaign.status).toBe('CANCELLED');
      },
    );

    it('ends the campaign when one of its payments is given back whole by hand, and gives back the other', async () => {
      const { campaign, second } = await raised();
      Object.assign(campaign, { spentCents: 1000 });
      await events.refunds.handleChargeRefunded({
        payment_intent: `pi_${second.id}`,
        amount: 1815,
        amount_refunded: 1815,
      });
      expect(campaign.status).toBe('CANCELLED');
      await refunds.refundWhatIsDue();
      expect(db.payments[0].refundBudgetCents).toBe(4000);
      // What would be owed of it if its refund failed; it is not sent again.
      expect(db.payments[1].refundBudgetCents).toBe(1500);
      expect(provider.refundWithCreditNote).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        'given back by hand',
        (session: Parameters<typeof dispute>[0]) =>
          events.refunds.handleChargeRefunded({
            payment_intent: `pi_${session.id}`,
            amount: 6050,
            amount_refunded: 6050,
          }),
      ],
      [
        'taken back by the bank',
        (session: Parameters<typeof dispute>[0]) => dispute(session, 'lost'),
      ],
    ])(
      'gives back of the others no more than what was not spent when the first is %s',
      async (_case, givenBack) => {
        const { campaign, first } = await raised();
        Object.assign(campaign, { spentCents: 1000 });
        await givenBack(first);
        // 5500 not spent of 6500: 5000 of the first, and the rest.
        expect(
          db.payments.map(({ refundBudgetCents }) => refundBudgetCents),
        ).toEqual([5000, 500]);
      },
    );

    it('leaves alone a campaign paid again since', async () => {
      const { campaign, first, second } = await raised();
      await payments.cancel(owner, campaign.id);
      campaign.status = 'DRAFT';
      setOf(campaign).endsOn = new Date('2026-03-30');
      setOf(campaign).startsOn = new Date('2026-03-20');
      vi.setSystemTime(new Date('2026-03-16T12:00Z'));
      await payments.pay(owner, campaign.id, input);
      await payOn(lastPage());
      await dispute(first, 'lost');
      await dispute(second, 'lost', 'dp_2', 1815);
      expect(campaign).toMatchObject({ status: 'ACTIVE', disputedAt: null });
    });

    it('sends the ads to review only when it brings an address to check that nobody has seen', async () => {
      const noVat = { amount_total: 1500, total_details: { amount_tax: 0 } };
      const { campaign } = await running();
      const ask = (cents: number, postalCode: string) =>
        payments.raiseBudget(owner, campaign.id, {
          ...wants(campaign, cents),
          address: { ...address, postalCode },
        });
      await ask(800, '35001');
      await payOn(lastPage(), noVat);
      expect(campaign.status).toBe('IN_REVIEW');
      expect(db.ads[0].reviewStatus).toBe('PENDING');

      db.ads[0].reviewStatus = 'APPROVED';
      campaign.status = 'ACTIVE';
      await ask(1100, '35001');
      await payOn(lastPage(), noVat);
      expect(setOf(campaign).budgetCents).toBe(1100);
      expect(campaign.status).toBe('ACTIVE');
      expect(db.ads[0].reviewStatus).toBe('APPROVED');

      // One that waits is sent again: what staff look at has changed.
      db.ads[0].reviewStatus = 'PENDING';
      const seen = db.ads[0].submittedAt;
      vi.setSystemTime(new Date('2026-03-15T13:00Z'));
      await ask(1400, '51001');
      await payOn(lastPage(), noVat);
      expect(db.ads[0].submittedAt).not.toEqual(seen);
    });

    it('never takes what it cannot read for the payment of a whole campaign', async () => {
      const { campaign } = await running();
      await payments.raiseBudget(owner, campaign.id, wants(campaign, 800));
      db.payments[1].budgetRaises = [{ adSetId: 'x', toCents: -1 }];
      await expect(payOn(lastPage())).rejects.toThrow('cannot be read');
      expect(db.payments[1].status).toBe('PENDING');
    });
  });

  describe('a refund made in the provider’s dashboard', () => {
    const refund = (session: Session, cents: number) =>
      events.refunds.handleChargeRefunded({
        payment_intent: `pi_${session.id}`,
        amount: 6050,
        amount_refunded: cents,
      });

    it('in full, ends the campaign', async () => {
      const { campaign, session } = await paid();
      await refund(session, 6050);
      expect((await campaigns.get(owner, campaign.id)).status).toBe(
        'CANCELLED',
      );
      // Nothing more is owed, nor asked of the provider.
      expect(db.payments[0].closedAt).toEqual(expect.any(Date));
      await refunds.refundWhatIsDue();
      expect(provider.refundWithCreditNote).not.toHaveBeenCalled();
    });

    it('of a payment the campaign did not take, leaves the one that paid it', async () => {
      const campaign = ready();
      await payments.pay(owner, campaign.id, input);
      const [wrong] = provider.sessions;
      await payOn(wrong, { currency: 'usd' });
      await payments.pay(owner, campaign.id, input);
      await payOn(provider.sessions[1]);
      expect(campaign.status).toBe('IN_REVIEW');
      await refund(wrong, 6050);
      await dispute(wrong, 'lost');
      expect(campaign).toMatchObject({ status: 'IN_REVIEW', disputedAt: null });
    });

    it('told before the payment is recorded, is asked for again, never lost', async () => {
      const campaign = ready();
      await payments.pay(owner, campaign.id, input);
      const [session] = provider.sessions;
      const early = {
        payment_intent: `pi_${session.id}`,
        amount: 6050,
        amount_refunded: 6050,
        metadata: session.params.payment_intent_data.metadata,
      };
      await expect(events.refunds.handleChargeRefunded(early)).rejects.toThrow(
        'refunded before it was recorded',
      );
      await payOn(session);
      await events.refunds.handleChargeRefunded(early);
      expect(campaign.status).toBe('CANCELLED');
    });

    it('in part, or of one already over, leaves it as it is', async () => {
      const { campaign, session } = await paid();
      await refund(session, 100);
      expect(campaign.status).toBe('IN_REVIEW');
      campaign.status = 'COMPLETED';
      await refund(session, 6050);
      expect(campaign.status).toBe('COMPLETED');
    });
  });
});
