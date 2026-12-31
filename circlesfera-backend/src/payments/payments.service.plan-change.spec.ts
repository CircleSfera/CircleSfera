import { SubscriptionStatus } from '@prisma/client';
import type Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paymentServices } from './testing/payment-services.js';

const sentry = vi.hoisted(() => ({
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));
vi.mock('@sentry/nestjs', () => sentry);

// Changing the plan held for another one, against a row and a subscription
// at the provider that both keep what is written to them: what is proved is
// where each ends, not which calls were made.

type Row = Record<string, any>;

const DAY = 86_400_000;
const NOW = new Date('2026-11-11T00:00:00.000Z');
const PERIOD_START = new Date('2026-11-01T00:00:00.000Z');
const PERIOD_END = new Date('2026-12-01T00:00:00.000Z');
const seconds = (date: Date) => date.getTime() / 1000;

const plan = (over: Row): Row => ({
  isActive: true,
  addOn: false,
  currency: 'EUR',
  features: [],
  forAccountType: null,
  ...over,
});
const PLANS: Row[] = [
  plan({
    id: 'plus',
    name: 'Plus',
    priceCents: 399,
    yearlyPriceCents: 3990,
    stripeProductId: 'prod_plus',
    stripePriceId: 'plus_month',
    yearlyStripePriceId: 'plus_year',
  }),
  plan({
    id: 'creator',
    name: 'Creator',
    priceCents: 1499,
    yearlyPriceCents: 14990,
    stripeProductId: 'prod_creator',
    stripePriceId: 'creator_month',
    yearlyStripePriceId: 'creator_year',
    forAccountType: 'CREATOR',
    features: ['studio_pro'],
  }),
  plan({
    id: 'business',
    name: 'Business',
    priceCents: 4999,
    yearlyPriceCents: 49990,
    stripeProductId: 'prod_business',
    stripePriceId: 'business_month',
    yearlyStripePriceId: 'business_year',
    forAccountType: 'BUSINESS',
  }),
  plan({
    id: 'monthly_only',
    name: 'Monthly only',
    priceCents: 2999,
    yearlyPriceCents: null,
    stripeProductId: 'prod_monthly',
    stripePriceId: 'only_month',
    yearlyStripePriceId: null,
  }),
  plan({
    id: 'dollars',
    name: 'Dollars',
    priceCents: 2999,
    currency: 'USD',
    stripeProductId: 'prod_usd',
    stripePriceId: 'usd_month',
  }),
  plan({
    id: 'badge',
    name: 'Badge',
    priceCents: 2999,
    stripeProductId: 'prod_badge',
    stripePriceId: 'badge_month',
    features: ['verified_badge'],
  }),
  plan({ id: 'retired', name: 'Retired', priceCents: 100, isActive: false }),
  plan({ id: 'studio', name: 'Studio', priceCents: 499, addOn: true }),
];
const priceAt = (id: string) => {
  const of = PLANS.find(
    (p) => p.stripePriceId === id || p.yearlyStripePriceId === id,
  )!;
  const yearly = of.yearlyStripePriceId === id;
  return {
    id,
    product: of.stripeProductId,
    unit_amount: yearly ? of.yearlyPriceCents : of.priceCents,
    recurring: { interval: yearly ? 'year' : 'month' },
  };
};

// The part of a Prisma `where` these writes use.
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, wanted]) => {
    if (key === 'OR') return wanted.some((one: Row) => matches(row, one));
    if (key === 'AND') return wanted.every((one: Row) => matches(row, one));
    if (key === 'NOT') return !matches(row, wanted);
    const value = row[key] ?? null;
    if (wanted instanceof Date) return value?.getTime() === wanted.getTime();
    if (wanted === null || typeof wanted !== 'object') return value === wanted;
    if ('in' in wanted) return wanted.in.includes(value);
    if ('not' in wanted) return value !== wanted.not;
    if ('equals' in wanted && 'lt' in wanted) {
      return (
        value !== null &&
        value.getTime() === wanted.equals.getTime() &&
        value < wanted.lt
      );
    }
    if ('lte' in wanted) return value !== null && value <= wanted.lte;
    if ('lt' in wanted) return value !== null && value < wanted.lt;
    throw new Error(`where not known here: ${key}`);
  });
}

describe('PaymentsService: changing plan', () => {
  let rows: Row[];
  let provider: Row;
  let accountType: string;
  let payer: Row;
  let owedToday: number;
  let emails: { [name: string]: ReturnType<typeof vi.fn> };
  let stripe: { [name: string]: ReturnType<typeof vi.fn> };
  let prisma: any;
  let services: ReturnType<typeof paymentServices>;
  let syncTier: ReturnType<typeof vi.fn>;
  const row = () => rows[0];

  const hold = (planId: string, interval: 'month' | 'year' = 'month') => {
    const held = PLANS.find((p) => p.id === planId)!;
    const price = priceAt(
      interval === 'year' ? held.yearlyStripePriceId : held.stripePriceId,
    );
    rows = [
      {
        id: 'sub_1',
        userId: 'u_1',
        profileId: 'prof_1',
        planId,
        stripeSubscriptionId: 'stripe_1',
        status: SubscriptionStatus.ACTIVE,
        addOn: false,
        billingInterval: interval,
        periodPriceCents: price.unit_amount,
        currentPeriodStart: PERIOD_START,
        currentPeriodEnd: PERIOD_END,
        providerStartedAt: new Date('2026-01-01T00:00:00.000Z'),
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        cancelAtPeriodEnd: false,
        withdrawnAt: null,
        contractStartedAt: null,
        moveClaimedAt: null,
        withdrawalClaimedAt: null,
        nextPlanId: null,
        nextPriceCents: null,
        endedInPlanAt: null,
      },
    ];
    provider = {
      id: 'stripe_1',
      status: 'active',
      cancel_at_period_end: false,
      metadata: {},
      pending_update: null,
      latest_invoice: null,
      items: {
        data: [
          {
            id: 'si_1',
            current_period_start: seconds(PERIOD_START),
            current_period_end: seconds(PERIOD_END),
            price,
          },
        ],
      },
    };
  };
  const item = () => provider.items.data[0];
  const mark = (metadata: Record<string, string>) => {
    provider.metadata = { ...provider.metadata, ...metadata };
    for (const [key, value] of Object.entries(provider.metadata)) {
      if (value === '') delete provider.metadata[key];
    }
  };
  // The provider's notice of the state it holds.
  const notice = (object: Row = provider) =>
    services.notices.processWebhookEvent({
      id: `evt_${Math.random()}`,
      type: 'customer.subscription.updated',
      data: { object },
    } as unknown as Stripe.Event);
  // The period paid ends and the next one begins at the price held.
  const renew = () => {
    item().current_period_start = seconds(PERIOD_END);
    item().current_period_end = seconds(new Date('2027-01-01T00:00:00.000Z'));
  };
  // The provider can end the plan and refund these paid invoices, newest first.
  const withdrawable = (paid: Row[]) => {
    stripe.latestPaidInvoice.mockImplementation(async () => paid[0] ?? null);
    Object.assign(stripe, {
      endSubscriptionNow: vi.fn().mockResolvedValue(undefined),
      paidInvoices: vi.fn().mockResolvedValue(paid),
      refundSubscriptionPayment: vi.fn(
        async ({ paymentIntentId, amountInCents }: Row) => ({
          refund: { id: `re_${paymentIntentId}`, currency: 'eur' },
          refundedCents: amountInCents,
        }),
      ),
    });
    emails.sendPlanWithdrawnEmail = vi.fn().mockResolvedValue(undefined);
  };
  const refuseRefundOf = (refused: string, reason: unknown) => {
    stripe.refundSubscriptionPayment = vi.fn(
      async ({ paymentIntentId, amountInCents }: Row) => {
        if (paymentIntentId === refused) throw reason;
        return {
          refund: { id: `re_${paymentIntentId}`, currency: 'eur' },
          refundedCents: amountInCents,
        };
      },
    );
  };
  const paidInvoice = (over: Row = {}): Row => ({
    id: 'in_1',
    totalCents: 399,
    amountPaidCents: 399,
    paidCents: 399,
    creditCents: 0,
    currency: 'eur',
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    paymentIntentId: 'pi_1',
    ...over,
  });
  const up = (planId: string, amountDueCents = owedToday) =>
    services.changes.changePlan('u_1', 'prof_1', {
      planId,
      direction: 'up',
      amountDueCents,
    });
  const down = (planId: string) =>
    services.changes.changePlan('u_1', 'prof_1', { planId, direction: 'down' });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    accountType = 'CREATOR';
    owedToday = 1233;
    payer = {
      email: 'ana@example.com',
      isTestAccount: false,
      identityVerifiedAt: new Date('2026-01-01T00:00:00.000Z'),
      dateOfBirth: new Date('1990-01-01T00:00:00.000Z'),
      identityBirthDate: new Date('1990-01-01T00:00:00.000Z'),
    };
    hold('plus');
    vi.clearAllMocks();
    const subscriptions = {
      findFirst: vi.fn(async ({ where }: Row) => {
        const found = rows.find((r) => matches(r, where));
        return found
          ? {
              ...found,
              plan: PLANS.find((p) => p.id === found.planId),
              profile: { username: 'ana' },
              user: { email: payer.email },
            }
          : null;
      }),
      findUnique: vi.fn((args: Row) => subscriptions.findFirst(args)),
      findMany: vi.fn(async ({ where }: Row) =>
        where.addOn === true && where.endedInPlanAt
          ? []
          : 'withdrawalClaimedAt' in where
            ? rows.filter((r) => matches(r, where)).map((r) => ({ ...r }))
            : rows
                .filter((r) => r.addOn === (where.addOn ?? r.addOn))
                .filter((r) => r.profileId !== 'prof_1'),
      ),
      count: vi.fn(async ({ where }: Row) => {
        const { plan: wanted, ...own } = where;
        return rows.filter(
          (r) =>
            matches(r, own) &&
            (!wanted ||
              PLANS.find((p) => p.id === r.planId)!.features.includes(
                'studio_pro',
              )),
        ).length;
      }),
      updateMany: vi.fn(async ({ where, data }: Row) => {
        const found = rows.filter((r) => matches(r, where));
        for (const one of found) Object.assign(one, data);
        return { count: found.length };
      }),
    };
    prisma = {
      platformSubscription: subscriptions,
      platformPlan: {
        findFirst: vi.fn(
          async ({ where }: Row) =>
            PLANS.find((p) => matches(p, where)) ?? null,
        ),
        findUnique: vi.fn(
          async ({ where }: Row) =>
            PLANS.find((p) => p.id === where.id) ?? null,
        ),
      },
      user: { findUnique: vi.fn(async () => payer) },
      profile: {
        findFirst: vi.fn(async () => ({ accountType })),
        findUnique: vi.fn(async () => ({ username: 'ana' })),
      },
      paymentDispute: { findMany: vi.fn().mockResolvedValue([]) },
      adCampaignPayment: { findMany: vi.fn().mockResolvedValue([]) },
      webhookEvent: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: vi.fn().mockResolvedValue({}),
        update: vi.fn().mockResolvedValue({}),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: vi.fn((run: (tx: unknown) => unknown) => run(prisma)),
    };
    stripe = {
      // The last paid invoice, unless a test says otherwise, is that of the
      // period running.
      latestPaidInvoice: vi.fn(async () =>
        paidInvoice({
          periodStart: new Date(item().current_period_start * 1000),
          periodEnd: new Date(item().current_period_end * 1000),
        }),
      ),
      assertPaymentsEnabled: vi.fn().mockResolvedValue(undefined),
      getSubscription: vi.fn(async () => structuredClone(provider)),
      getSubscriptionWithInvoice: vi.fn(async () => structuredClone(provider)),
      previewSubscriptionPrice: vi.fn(async () => owedToday),
      voidOpenInvoices: vi.fn(async () => {
        provider.pending_update = null;
        return 1;
      }),
      switchSubscriptionPrice: vi.fn(async ({ priceId, metadata }: Row) => {
        mark(metadata);
        Object.assign(item(), {
          price: priceAt(priceId),
          current_period_start: seconds(NOW),
          current_period_end: seconds(new Date('2026-12-11T00:00:00.000Z')),
        });
        return structuredClone(provider);
      }),
      setNextSubscriptionPrice: vi.fn(async ({ priceId, metadata }: Row) => {
        mark(metadata);
        item().price = priceAt(priceId);
        return structuredClone(provider);
      }),
    };
    emails = {
      sendPlanChangedEmail: vi.fn().mockResolvedValue(undefined),
      sendPlanChangeComingEmail: vi.fn().mockResolvedValue(undefined),
    };
    syncTier = vi.fn().mockResolvedValue(undefined);
    services = paymentServices({
      prisma,
      stripe,
      email: emails,
      users: { syncUserTier: syncTier },
    });
    for (const one of Object.values(services)) {
      Object.assign(one, {
        logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
      });
    }
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('for a higher-priced plan', () => {
    it('shows what is paid today, changing nothing', async () => {
      await expect(
        services.changes.previewPlanChange('u_1', 'prof_1', 'creator'),
      ).resolves.toEqual({
        planId: 'creator',
        planName: 'Creator',
        direction: 'up',
        billingInterval: 'month',
        priceCents: 1499,
        currency: 'EUR',
        amountDueCents: 1233,
        startsAt: NOW,
      });
      expect(stripe.previewSubscriptionPrice).toHaveBeenCalledWith({
        subscriptionId: 'stripe_1',
        itemId: 'si_1',
        priceId: 'creator_month',
      });
      expect(row().planId).toBe('plus');
      expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
    });

    it('starts now, with new 14 days to withdraw, and tells the payer', async () => {
      const status = await up('creator');

      expect(row()).toMatchObject({
        planId: 'creator',
        periodPriceCents: 1499,
        currentPeriodStart: NOW,
        contractStartedAt: NOW,
        nextPlanId: null,
        // Let go, so the next change can be asked for.
        moveClaimedAt: null,
      });
      expect(status).toMatchObject({
        pending: false,
        paymentUrl: null,
        subscription: {
          planName: 'Creator',
          withdrawableUntil: new Date(NOW.getTime() + 14 * DAY),
        },
      });
      // All of it: the provider refuses a move that also gives a date.
      expect(stripe.switchSubscriptionPrice).toHaveBeenCalledWith({
        subscriptionId: 'stripe_1',
        itemId: 'si_1',
        priceId: 'creator_month',
        metadata: expect.objectContaining({
          plan_start_consent: expect.any(String),
        }),
        idempotencyKey: `plan_change_stripe_1_creator_${NOW.getTime()}`,
      });
      expect(emails.sendPlanChangedEmail).toHaveBeenCalledWith(
        'ana@example.com',
        {
          planName: 'Creator',
          username: 'ana',
          priceCents: 1499,
          currency: 'EUR',
          renewsAt: new Date('2026-12-11T00:00:00.000Z'),
          withdrawableUntil: new Date(NOW.getTime() + 14 * DAY),
        },
      );
    });

    it('its repeated notices change and tell nothing again', async () => {
      await up('creator');
      await notice();
      await notice();
      expect(row().planId).toBe('creator');
      expect(emails.sendPlanChangedEmail).toHaveBeenCalledTimes(1);
    });

    it('a copy read before the change never takes the plan back', async () => {
      const before = structuredClone(provider);
      await up('creator');
      stripe.getSubscription.mockResolvedValueOnce(before);
      await notice(before);
      expect(row()).toMatchObject({
        planId: 'creator',
        periodPriceCents: 1499,
        contractStartedAt: NOW,
      });
    });

    it('stays by the year for a plan paid by the year', async () => {
      hold('plus', 'year');
      await up('creator');
      expect(row()).toMatchObject({
        planId: 'creator',
        billingInterval: 'year',
        periodPriceCents: 14990,
      });
    });

    it('charges nothing when it costs more than the payer was shown', async () => {
      await expect(up('creator', 1232)).rejects.toMatchObject({
        errorCode: 'PLAN_CHANGE_OUTDATED',
      });
      expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
      expect(row()).toMatchObject({ planId: 'plus', moveClaimedAt: null });
    });

    it('charges nothing without an amount accepted', async () => {
      await expect(
        services.changes.changePlan('u_1', 'prof_1', {
          planId: 'creator',
          direction: 'up',
        }),
      ).rejects.toMatchObject({ errorCode: 'PLAN_CHANGE_OUTDATED' });
      expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
    });

    it('keeps the plan held while the charge waits for the payer, gives its page again, and changes once it is paid', async () => {
      stripe.switchSubscriptionPrice.mockImplementationOnce(
        async ({ metadata }: Row) => {
          mark(metadata);
          provider.pending_update = {
            subscription_items: [{ price: { id: 'creator_month' } }],
          };
          provider.latest_invoice = {
            status: 'open',
            hosted_invoice_url: 'https://pay.example/1',
          };
          return structuredClone(provider);
        },
      );
      await expect(up('creator')).resolves.toMatchObject({
        pending: true,
        paymentUrl: 'https://pay.example/1',
        subscription: { planName: 'Plus' },
      });
      await notice();
      expect(row()).toMatchObject({ planId: 'plus', contractStartedAt: null });

      await expect(up('creator')).resolves.toMatchObject({
        paymentUrl: 'https://pay.example/1',
      });
      expect(stripe.switchSubscriptionPrice).toHaveBeenCalledTimes(1);

      provider.pending_update = null;
      item().price = priceAt('creator_month');
      item().current_period_start = seconds(NOW);
      await notice();
      expect(row()).toMatchObject({
        planId: 'creator',
        contractStartedAt: NOW,
      });
    });

    it('ends the add-on the new plan includes', async () => {
      rows.push({
        ...row(),
        id: 'sub_add_on',
        planId: 'studio',
        stripeSubscriptionId: 'stripe_add_on',
        addOn: true,
      });
      await up('creator');
      expect(rows[1]).toMatchObject({
        status: SubscriptionStatus.CANCELLED,
        endedInPlanAt: NOW,
      });
    });

    it('is not charged again when the provider already made it', async () => {
      stripe.switchSubscriptionPrice.mockImplementationOnce(
        async ({ priceId, metadata }: Row) => {
          mark(metadata);
          item().price = priceAt(priceId);
          item().current_period_start = seconds(NOW);
          throw new Error('no answer');
        },
      );
      await expect(up('creator')).rejects.toThrow('no answer');
      expect(row()).toMatchObject({ planId: 'plus', moveClaimedAt: null });

      await up('creator');
      expect(row().planId).toBe('creator');
      expect(stripe.switchSubscriptionPrice).toHaveBeenCalledTimes(1);
    });

    it('can be withdrawn from before its notice comes', async () => {
      item().price = priceAt('creator_month');
      item().current_period_start = seconds(NOW);
      mark({ moved_to_plan: 'creator' });
      withdrawable([]);
      stripe.latestPaidInvoice.mockResolvedValue(null);
      // Past the 14 days of the plan it had, not of the one just paid.
      await services.withdrawals.withdrawPlan('u_1', 'prof_1');
      expect(row()).toMatchObject({
        planId: 'creator',
        contractStartedAt: NOW,
        withdrawnAt: NOW,
      });
      // By the name of the plan just paid.
      expect(emails.sendPlanWithdrawnEmail.mock.calls[0][1]).toBe('Creator');
    });

    describe('withdrawn from at once', () => {
      // 1,499 less the 266 left of the 399 paid before.
      const moved = paidInvoice({
        id: 'in_2',
        totalCents: 1233,
        amountPaidCents: 1233,
        paidCents: 1233,
        creditCents: 266,
        periodStart: NOW,
        periodEnd: new Date('2026-12-11T00:00:00.000Z'),
        paymentIntentId: 'pi_2',
      });
      const refunded = () =>
        stripe.refundSubscriptionPayment.mock.calls.map(([asked]) => [
          asked.paymentIntentId,
          asked.amountInCents,
        ]);

      it('gives back both what it cost and what was taken off for the plan before, each to its payment', async () => {
        await up('creator');
        withdrawable([moved, paidInvoice(), paidInvoice({ id: 'in_0' })]);
        await services.withdrawals.withdrawPlan('u_1', 'prof_1');
        expect(refunded()).toEqual([
          ['pi_2', 1233],
          ['pi_1', 266],
        ]);
        const keys = stripe.refundSubscriptionPayment.mock.calls.map(
          ([asked]) => asked.idempotencyKey,
        );
        expect(new Set(keys).size).toBe(2);
        expect(row()).toMatchObject({
          withdrawalRefundCents: 1499,
          withdrawalRefundId: 're_pi_2,re_pi_1',
          withdrawalOwedByStaffCents: 0,
        });
      });

      it('after two changes, follows the credit to the first payment', async () => {
        await up('creator');
        withdrawable([
          { ...moved, id: 'in_3', creditCents: 1499, paymentIntentId: 'pi_3' },
          moved,
          paidInvoice(),
        ]);
        await services.withdrawals.withdrawPlan('u_1', 'prof_1');
        expect(refunded()).toEqual([
          ['pi_3', 1233],
          ['pi_2', 1233],
          ['pi_1', 266],
        ]);
      });

      it('an earlier payment paid from the balance, or that can no longer be refunded, is left to staff', async () => {
        await up('creator');
        withdrawable([moved, paidInvoice({ paymentIntentId: null })]);
        await services.withdrawals.withdrawPlan('u_1', 'prof_1');
        expect(refunded()).toEqual([['pi_2', 1233]]);
        expect(row().withdrawalOwedByStaffCents).toBe(266);

        hold('plus');
        await up('creator');
        withdrawable([moved, paidInvoice()]);
        refuseRefundOf('pi_1', { type: 'StripeInvalidRequestError' });
        await services.withdrawals.withdrawPlan('u_1', 'prof_1');
        expect(row()).toMatchObject({
          withdrawnAt: NOW,
          withdrawalRefundCents: 1233,
          withdrawalOwedByStaffCents: 266,
        });
      });

      it('marks nothing while the provider cannot answer for one of them', async () => {
        await up('creator');
        withdrawable([moved, paidInvoice()]);
        refuseRefundOf('pi_1', new Error('no answer'));
        await expect(
          services.withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject({ errorCode: 'PAYMENT_PROVIDER_UNAVAILABLE' });
        expect(row().withdrawnAt).toBeNull();
      });

      const endsOnce = () =>
        stripe.endSubscriptionNow.mockImplementation(async () => {
          if (provider.status === 'canceled') {
            throw { type: 'StripeInvalidRequestError' };
          }
          Object.assign(provider, {
            status: 'canceled',
            ended_at: seconds(new Date()),
          });
        });
      // The provider ends the plan and gives back the last payment; the
      // earlier one cannot be asked for, and its notice of the end comes.
      const stopHalfWay = async () => {
        await up('creator');
        withdrawable([moved, paidInvoice()]);
        endsOnce();
        refuseRefundOf('pi_1', new Error('no answer'));
        await expect(
          services.withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject({ errorCode: 'PAYMENT_PROVIDER_UNAVAILABLE' });
        await notice();
        expect(row()).toMatchObject({ status: 'CANCELLED', withdrawnAt: null });
      };
      const later = (ms: number) =>
        vi.setSystemTime(new Date(NOW.getTime() + ms));

      it('stopped half-way, is finished by itself, for what was unused when it ended', async () => {
        await stopHalfWay();
        // While the request may still be at work, it is left to it.
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(0);
        later(3_600_000);
        // The provider still does not answer: tried again on the next run.
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(0);
        expect(row().withdrawnAt).toBeNull();

        refuseRefundOf('none', null);
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(1);
        expect(refunded()).toEqual([
          ['pi_2', 1233],
          ['pi_1', 266],
        ]);
        expect(row()).toMatchObject({
          withdrawalRefundCents: 1499,
          withdrawalOwedByStaffCents: 0,
        });
        expect(emails.sendPlanWithdrawnEmail).toHaveBeenCalledTimes(1);
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(0);
      });

      it('stopped half-way, is finished when the person tries again', async () => {
        await stopHalfWay();
        await expect(
          services.withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject({ errorCode: 'PAYMENT_PROVIDER_UNAVAILABLE' });
        refuseRefundOf('none', null);
        await services.withdrawals.withdrawPlan('u_1', 'prof_1');
        expect(row().withdrawalRefundCents).toBe(1499);
        await expect(
          services.withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject({ errorCode: 'SUBSCRIPTION_NOT_FOUND' });
      });

      it('a try again that is refused does not lose what an earlier one left', async () => {
        await up('creator');
        withdrawable([moved, paidInvoice()]);
        refuseRefundOf('pi_1', new Error('no answer'));
        const failed = { errorCode: 'PAYMENT_PROVIDER_UNAVAILABLE' };
        await expect(
          services.withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject(failed);
        // Asked again before the notice of the end, and nothing answers.
        later(60_000);
        stripe.latestPaidInvoice.mockRejectedValueOnce(new Error('no answer'));
        await expect(
          services.withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toThrow('no answer');
        expect(row().withdrawalClaimedAt).toEqual(NOW);
      });

      it('two at once: the one refused does not lose what the other left half-way', async () => {
        await up('creator');
        withdrawable([moved]);
        stripe.refundSubscriptionPayment.mockImplementation(async () => {
          row().withdrawalClaimedAt = null;
          throw new Error('no answer');
        });
        await expect(
          services.withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject({ errorCode: 'PAYMENT_PROVIDER_UNAVAILABLE' });
        expect(row().withdrawalClaimedAt).toEqual(NOW);
      });

      it('counts what the team gave back by hand since the plan ended', async () => {
        await stopHalfWay();
        later(3_600_000);
        refuseRefundOf('none', null);
        await services.withdrawals.finishWithdrawals();
        for (const [asked] of stripe.refundSubscriptionPayment.mock.calls) {
          expect(asked.countSince).toEqual(
            new Date(NOW.getTime() - 10 * 60_000),
          );
        }
      });

      it('one that cannot even be read is told to the team at the end of the tries, and then left to them', async () => {
        await stopHalfWay();
        stripe.getSubscription.mockRejectedValue(new Error('no answer'));
        later(3_600_000);
        // Nor can the failure be noted: the next run goes on all the same.
        prisma.platformSubscription.updateMany.mockRejectedValueOnce(
          new Error('db'),
        );
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(0);
        // However old, one failure is only one try.
        later(30 * DAY);
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(0);
        expect(row().withdrawalTries).toBe(1);
        expect(sentry.captureMessage).not.toHaveBeenCalled();
        later(3_600_000);
        row().withdrawalTries = 71;
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(0);
        expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
        expect(sentry.captureMessage.mock.calls[0][1].extra.owes).toBe(
          'unknown',
        );
        expect(row()).toMatchObject({ withdrawnAt: null });
        stripe.getSubscription.mockClear();
        later(5 * DAY);
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(0);
        expect(stripe.getSubscription).not.toHaveBeenCalled();
      });

      it('tried again before the notice of the end, gives back what was unused when it ended', async () => {
        await up('creator');
        withdrawable([moved, paidInvoice()]);
        endsOnce();
        refuseRefundOf('pi_1', new Error('no answer'));
        const failed = { errorCode: 'PAYMENT_PROVIDER_UNAVAILABLE' };
        await expect(
          services.withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject(failed);
        expect(row().status).toBe('ACTIVE');
        later(2 * DAY);
        await expect(
          services.withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject(failed);
        refuseRefundOf('none', null);
        await services.withdrawals.withdrawPlan('u_1', 'prof_1');
        expect(refunded()).toEqual([
          ['pi_2', 1233],
          ['pi_1', 266],
        ]);
        expect(row().withdrawalRefundCents).toBe(1499);
      });

      it('what an earlier one left to the team does not hide a new withdrawal', async () => {
        await up('creator');
        Object.assign(row(), {
          withdrawalClaimedAt: new Date(NOW.getTime() - DAY),
          withdrawalFinishedAt: new Date(NOW.getTime() - DAY),
          withdrawalTries: 72,
        });
        withdrawable([moved, paidInvoice()]);
        endsOnce();
        refuseRefundOf('pi_1', new Error('no answer'));
        await expect(
          services.withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject({ errorCode: 'PAYMENT_PROVIDER_UNAVAILABLE' });
        await notice();
        later(3_600_000);
        refuseRefundOf('none', null);
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(1);
        expect(row().withdrawalRefundCents).toBe(1499);
      });

      it('ended at the provider by the team before the person asks, counts what the team refunded since', async () => {
        withdrawable([paidInvoice()]);
        row().contractStartedAt = new Date(NOW.getTime() - 2 * DAY);
        const endedAt = new Date(NOW.getTime() - DAY);
        Object.assign(provider, {
          status: 'canceled',
          ended_at: seconds(endedAt),
        });
        await services.withdrawals.withdrawPlan('u_1', 'prof_1');
        expect(stripe.refundSubscriptionPayment).toHaveBeenCalledWith(
          expect.objectContaining({
            // One made just before ending it counts too.
            countSince: new Date(seconds(endedAt) * 1000 - 10 * 60_000),
          }),
        );
        expect(row().withdrawnAt).toEqual(NOW);
      });

      it('one from long ago is refunded by nobody but the team, told once', async () => {
        await stopHalfWay();
        refuseRefundOf('none', null);
        stripe.refundSubscriptionPayment.mockClear();
        later(8 * DAY);
        await expect(
          services.withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject({ errorCode: 'PAYMENT_PROVIDER_UNAVAILABLE' });
        expect(sentry.captureMessage).not.toHaveBeenCalled();
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(0);
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(0);
        expect(stripe.refundSubscriptionPayment).not.toHaveBeenCalled();
        expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
        expect(sentry.captureMessage).toHaveBeenCalledWith(
          expect.stringContaining('check whether it was already paid back'),
          expect.objectContaining({
            extra: expect.objectContaining({
              why: 'asked for too long ago',
              owes: {
                totalCents: 1499,
                payments: [
                  { paymentIntentId: 'pi_2', refundCents: 1233 },
                  { paymentIntentId: 'pi_1', refundCents: 266 },
                ],
              },
            }),
          }),
        );
        expect(row()).toMatchObject({
          withdrawnAt: null,
          withdrawalFinishedAt: new Date(),
        });
      });

      it('one of a few days that no run has seen is still finished', async () => {
        await stopHalfWay();
        refuseRefundOf('none', null);
        later(5 * DAY);
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(1);
        expect(row().withdrawalRefundCents).toBe(1499);
      });

      it('asking again uses up none of the tries of the job', async () => {
        await stopHalfWay();
        row().withdrawalTries = 71;
        later(3_600_000);
        await expect(
          services.withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject({ errorCode: 'PAYMENT_PROVIDER_UNAVAILABLE' });
        expect(sentry.captureMessage).not.toHaveBeenCalled();
        expect(row()).toMatchObject({
          withdrawalTries: 71,
          withdrawalFinishedAt: null,
        });
      });

      it('a request that may still be at work keeps its claim when another one looks', async () => {
        withdrawable([paidInvoice()]);
        Object.assign(row(), {
          providerStartedAt: PERIOD_START,
          withdrawalClaimedAt: new Date(NOW.getTime() - 60_000),
        });
        const update = prisma.platformSubscription.updateMany;
        await services.withdrawals.withdrawPlan('u_1', 'prof_1');
        const letGo = update.mock.calls.findIndex(
          ([write]: [Row]) => write.data.withdrawalClaimedAt === null,
        );
        expect(await update.mock.results[letGo].value).toEqual({ count: 0 });
        expect(row().withdrawnAt).toEqual(NOW);
      });

      it('with no plan and a claim that does not apply, says there is no plan', async () => {
        Object.assign(row(), {
          status: 'CANCELLED',
          withdrawalClaimedAt: new Date(NOW.getTime() - 3_600_000),
        });
        await expect(
          services.withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject({ errorCode: 'SUBSCRIPTION_NOT_FOUND' });
        expect(row().withdrawalClaimedAt).toBeNull();
      });

      it('a refund the provider never answers about is left to staff in the end, with no figure written down', async () => {
        await stopHalfWay();
        later(3_600_000);
        row().withdrawalTries = 71;
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(0);
        expect(row()).toMatchObject({
          withdrawnAt: null,
          withdrawalFinishedAt: new Date(),
        });
        expect(row().withdrawalRefundCents ?? null).toBeNull();
        expect(row().withdrawalOwedByStaffCents ?? 0).toBe(0);
        expect(emails.sendPlanWithdrawnEmail).not.toHaveBeenCalled();
        expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
        expect(sentry.captureMessage).toHaveBeenCalledWith(
          expect.stringContaining('check whether it was already paid back'),
          expect.objectContaining({
            extra: expect.objectContaining({ why: 'every try failed' }),
          }),
        );
      });

      it('left to staff with the notice of the end never received, the plan stops all the same', async () => {
        await stopHalfWay();
        row().status = 'ACTIVE';
        syncTier.mockClear();
        later(8 * DAY);
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(0);
        expect(row()).toMatchObject({ status: 'CANCELLED', withdrawnAt: null });
        expect(syncTier).toHaveBeenCalledWith('u_1');
        await expect(
          services.withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject({ errorCode: 'SUBSCRIPTION_NOT_FOUND' });
      });

      it('a refund refused for good is left to staff, with what they owe', async () => {
        await stopHalfWay();
        refuseRefundOf('pi_1', { type: 'StripeInvalidRequestError' });
        later(3_600_000);
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(1);
        expect(row()).toMatchObject({
          withdrawalRefundCents: 1233,
          withdrawalOwedByStaffCents: 266,
        });
        // Told with the payment that could not be refunded.
        expect(sentry.captureMessage.mock.calls[0][1].extra).toMatchObject({
          refusedPaymentIntentIds: ['pi_1'],
        });
      });

      it('one the provider never ended, ended later by something else, or asked for too late is let go and refunds nothing', async () => {
        const started = async (over: Row, at: Row = {}) => {
          hold('plus');
          withdrawable([paidInvoice()]);
          Object.assign(row(), {
            providerStartedAt: PERIOD_START,
            withdrawalClaimedAt: NOW,
            ...at,
          });
          Object.assign(provider, over);
          await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(
            0,
          );
          expect(row()).toMatchObject({
            withdrawalClaimedAt: null,
            withdrawnAt: null,
          });
          expect(stripe.refundSubscriptionPayment).not.toHaveBeenCalled();
        };
        later(DAY);
        await started({ status: 'active' });
        await started({
          status: 'canceled',
          ended_at: seconds(new Date(NOW.getTime() + 3_600_000)),
        });
        await started(
          { status: 'canceled', ended_at: seconds(NOW) },
          { providerStartedAt: null },
        );
      });

      it('one that expired before its first payment is finished with nothing to refund', async () => {
        withdrawable([]);
        Object.assign(row(), {
          providerStartedAt: PERIOD_START,
          withdrawalClaimedAt: NOW,
        });
        provider.status = 'incomplete_expired';
        later(3_600_000);
        await expect(services.withdrawals.finishWithdrawals()).resolves.toBe(1);
        expect(row()).toMatchObject({
          withdrawnAt: new Date(),
          withdrawalRefundCents: 0,
        });
      });

      it('a last payment refused for good does not hold back the withdrawal', async () => {
        await up('creator');
        withdrawable([moved, paidInvoice()]);
        refuseRefundOf('pi_2', { type: 'StripeInvalidRequestError' });
        await services.withdrawals.withdrawPlan('u_1', 'prof_1');
        expect(row()).toMatchObject({
          withdrawnAt: NOW,
          withdrawalRefundCents: 266,
          withdrawalOwedByStaffCents: 1233,
        });
      });

      it('a late notice of the change tells nothing of a plan that ended', async () => {
        await up('creator');
        const late = structuredClone(provider);
        hold('plus');
        row().withdrawnAt = NOW;
        provider = late;
        emails.sendPlanChangedEmail.mockClear();
        await notice();
        expect(row().planId).toBe('plus');
        expect(emails.sendPlanChangedEmail).not.toHaveBeenCalled();
      });
    });

    it('is told to the payer even when what follows fails', async () => {
      syncTier.mockRejectedValueOnce(new Error('no answer'));
      await expect(up('creator')).rejects.toThrow('no answer');
      expect(emails.sendPlanChangedEmail).toHaveBeenCalledTimes(1);
    });

    it('is not made, nor shown, minutes before the renewal', async () => {
      vi.setSystemTime(new Date(PERIOD_END.getTime() - 5 * 60_000));
      const renewing = { errorCode: 'PLAN_RENEWING' };
      await expect(
        services.changes.previewPlanChange('u_1', 'prof_1', 'creator'),
      ).rejects.toMatchObject(renewing);
      await expect(up('creator')).rejects.toMatchObject(renewing);
      // By the period at the provider: a row whose renewal was not told yet
      // does not hold back a period already paid.
      renew();
      vi.setSystemTime(new Date(PERIOD_END.getTime() + DAY));
      await expect(
        services.changes.previewPlanChange('u_1', 'prof_1', 'creator'),
      ).resolves.toMatchObject({ direction: 'up' });
      hold('plus');
      vi.setSystemTime(new Date(PERIOD_END.getTime() - 5 * 60_000));
      await expect(
        services.changes.switchPlanToYearly('u_1', 'prof_1'),
      ).rejects.toMatchObject(renewing);
      expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
    });

    it('an email that fails leaves the change as it is', async () => {
      emails.sendPlanChangedEmail.mockRejectedValueOnce(new Error('mail down'));
      await up('creator');
      expect(row().planId).toBe('creator');
    });

    it('with no address to write to, changes all the same', async () => {
      payer.email = null;
      await up('creator');
      expect(row().planId).toBe('creator');
      expect(emails.sendPlanChangedEmail).not.toHaveBeenCalled();
    });

    it('a waiting charge for more than is accepted now gives way to a new one', async () => {
      const waits = (amount_due: number) => {
        provider.pending_update = {
          subscription_items: [{ price: { id: 'creator_month' } }],
        };
        provider.latest_invoice = {
          status: 'open',
          hosted_invoice_url: 'https://pay.example/1',
          amount_due,
        };
      };
      waits(owedToday);
      await expect(up('creator')).resolves.toMatchObject({
        paymentUrl: 'https://pay.example/1',
      });
      waits(owedToday + 1);
      await expect(up('creator')).resolves.toMatchObject({ pending: false });
      expect(stripe.voidOpenInvoices).toHaveBeenCalledWith('stripe_1');
      expect(row().planId).toBe('creator');
    });

    it('makes another unpaid move give way', async () => {
      provider.pending_update = {
        subscription_items: [{ price: { id: 'plus_year' } }],
      };
      provider.latest_invoice = {
        status: 'open',
        hosted_invoice_url: 'https://pay.example/year',
      };
      await expect(up('creator')).resolves.toMatchObject({ pending: false });
      expect(stripe.voidOpenInvoices).toHaveBeenCalledWith('stripe_1');
      expect(row().planId).toBe('creator');
    });

    it('is refused when that other move was paid meanwhile', async () => {
      provider.pending_update = {
        subscription_items: [{ price: { id: 'plus_year' } }],
      };
      stripe.voidOpenInvoices.mockImplementationOnce(async () => {
        provider.pending_update = null;
        item().price = priceAt('plus_year');
        return 0;
      });
      await expect(up('creator')).rejects.toMatchObject({
        errorCode: 'PLAN_CHANGE_OUTDATED',
      });
      expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
      expect(row().billingInterval).toBe('year');
    });
  });

  describe('for a lower-priced plan', () => {
    beforeEach(() => hold('creator'));

    it('shows when it starts, with nothing to pay', async () => {
      await expect(
        services.changes.previewPlanChange('u_1', 'prof_1', 'plus'),
      ).resolves.toMatchObject({
        direction: 'down',
        priceCents: 399,
        amountDueCents: 0,
        startsAt: PERIOD_END,
      });
      expect(stripe.previewSubscriptionPrice).not.toHaveBeenCalled();
    });

    it('keeps the plan and the price paid until the renewal, says what comes, and tells the payer', async () => {
      const status = await down('plus');

      expect(row()).toMatchObject({
        planId: 'creator',
        periodPriceCents: 1499,
        currentPeriodEnd: PERIOD_END,
        contractStartedAt: null,
      });
      expect(status.subscription).toMatchObject({
        planName: 'Creator',
        changeable: false,
        nextPlan: { id: 'plus', name: 'Plus', priceCents: 399 },
        yearlyPriceCents: null,
      });
      expect(emails.sendPlanChangeComingEmail).toHaveBeenCalledWith(
        'ana@example.com',
        {
          planName: 'Creator',
          nextPlanName: 'Plus',
          username: 'ana',
          priceCents: 399,
          currency: 'EUR',
          startsAt: PERIOD_END,
        },
      );
      expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
    });

    it('takes over when its period begins, and starts no new 14 days', async () => {
      await down('plus');
      renew();
      await notice();
      expect(row()).toMatchObject({
        planId: 'plus',
        periodPriceCents: 399,
        currentPeriodStart: PERIOD_END,
        contractStartedAt: null,
        nextPlanId: null,
        nextPriceCents: null,
      });
      expect(emails.sendPlanChangedEmail).not.toHaveBeenCalled();
    });

    it('after an earlier change to a higher-priced one, still takes over', async () => {
      hold('plus');
      await up('creator');
      await down('plus');
      expect(row()).toMatchObject({ planId: 'creator', nextPlanId: 'plus' });
      item().current_period_start = item().current_period_end;
      item().current_period_end += 30 * 86_400;
      await notice();
      expect(row()).toMatchObject({ planId: 'plus', contractStartedAt: NOW });
    });

    it('can be taken back: the plan held renews at the price it had', async () => {
      await down('plus');
      const status = await services.changes.keepPlan('u_1', 'prof_1');
      expect(status.subscription).toMatchObject({
        planName: 'Creator',
        changeable: true,
        nextPlan: null,
      });
      expect(item().price.id).toBe('creator_month');
      expect(provider.metadata).toEqual({});
      renew();
      await notice();
      expect(row()).toMatchObject({
        planId: 'creator',
        periodPriceCents: 1499,
      });
    });

    it('taking it back once its renewal has come leaves the new plan', async () => {
      await down('plus');
      renew();
      await services.changes.keepPlan('u_1', 'prof_1');
      expect(row().planId).toBe('plus');
      expect(stripe.setNextSubscriptionPrice).toHaveBeenCalledTimes(1);
    });

    it('there is nothing to take back without one', async () => {
      await expect(
        services.changes.keepPlan('u_1', 'prof_1'),
      ).rejects.toMatchObject({
        errorCode: 'SUBSCRIPTION_NOT_FOUND',
      });
      expect(stripe.setNextSubscriptionPrice).not.toHaveBeenCalled();
    });

    it('while it waits, no other change is made on top of it', async () => {
      await down('plus');
      accountType = 'BUSINESS';
      await expect(up('business')).rejects.toMatchObject({
        errorCode: 'PLAN_CHANGE_COMING',
      });
      await expect(
        services.changes.switchPlanToYearly('u_1', 'prof_1'),
      ).rejects.toMatchObject({ errorCode: 'PLAN_CHANGE_COMING' });
      expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
    });

    it('one the row does not show yet is brought to it, and nothing is charged on a price never paid', async () => {
      await down('plus');
      Object.assign(row(), { nextPlanId: null, nextPriceCents: null });
      accountType = 'BUSINESS';
      await expect(up('business')).rejects.toMatchObject({
        errorCode: 'PLAN_CHANGE_COMING',
      });
      expect(row().nextPlanId).toBe('plus');
      Object.assign(row(), { nextPlanId: null, nextPriceCents: null });
      await expect(
        services.changes.switchPlanToYearly('u_1', 'prof_1'),
      ).rejects.toMatchObject({ errorCode: 'PLAN_CHANGE_COMING' });
      expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
    });

    it('is not made, nor taken back, minutes before the renewal', async () => {
      vi.setSystemTime(new Date(PERIOD_END.getTime() - 9 * 60_000));
      await expect(down('plus')).rejects.toMatchObject({
        errorCode: 'PLAN_RENEWING',
      });
      await expect(
        services.changes.previewPlanChange('u_1', 'prof_1', 'plus'),
      ).rejects.toMatchObject({ errorCode: 'PLAN_RENEWING' });
      vi.setSystemTime(NOW);
      await down('plus');
      vi.setSystemTime(new Date(PERIOD_END.getTime() - 9 * 60_000));
      await expect(
        services.changes.keepPlan('u_1', 'prof_1'),
      ).rejects.toMatchObject({
        errorCode: 'PLAN_RENEWING',
      });
      expect(stripe.setNextSubscriptionPrice).toHaveBeenCalledTimes(1);
    });

    it('needs neither new payments nor the checks of who pays', async () => {
      stripe.assertPaymentsEnabled.mockRejectedValue(new Error('paused'));
      await expect(down('plus')).resolves.toMatchObject({ pending: false });
    });

    it('an email that fails, or no address, leaves the change as it is', async () => {
      emails.sendPlanChangeComingEmail.mockRejectedValueOnce(new Error('down'));
      await down('plus');
      expect(row().nextPlanId).toBe('plus');
      await services.changes.keepPlan('u_1', 'prof_1');
      emails.sendPlanChangeComingEmail.mockClear();
      payer.email = null;
      await down('plus');
      expect(row().nextPlanId).toBe('plus');
      expect(emails.sendPlanChangeComingEmail).not.toHaveBeenCalled();
    });

    it('of a plan bought before at another price goes by what is paid, not by the price on sale', async () => {
      row().periodPriceCents = 300;
      await expect(
        services.changes.previewPlanChange('u_1', 'prof_1', 'plus'),
      ).resolves.toMatchObject({ direction: 'up' });
      row().periodPriceCents = null;
      await expect(
        services.changes.previewPlanChange('u_1', 'prof_1', 'plus'),
      ).resolves.toMatchObject({ direction: 'down' });
      hold('creator', 'year');
      row().periodPriceCents = null;
      await expect(
        services.changes.previewPlanChange('u_1', 'prof_1', 'plus'),
      ).resolves.toMatchObject({ direction: 'down', priceCents: 3990 });
    });
  });

  it('a change that goes the other way than shown is refused', async () => {
    await expect(down('creator')).rejects.toMatchObject({
      errorCode: 'PLAN_CHANGE_OUTDATED',
    });
    expect(stripe.setNextSubscriptionPrice).not.toHaveBeenCalled();
  });

  it.each([
    ['no plan', () => (rows = []), 'creator', 'SUBSCRIPTION_NOT_FOUND'],
    [
      'a renewal that failed',
      () => (row().status = SubscriptionStatus.PAST_DUE),
      'creator',
      'SUBSCRIPTION_NOT_FOUND',
    ],
    [
      'a cancelled plan',
      () => (row().cancelAtPeriodEnd = true),
      'creator',
      'ACTIVE_SUBSCRIPTION_EXISTS',
    ],
    ['the plan held', () => {}, 'plus', 'ACTIVE_SUBSCRIPTION_EXISTS'],
    ['a plan off sale', () => {}, 'retired', 'PLAN_NOT_FOUND'],
    ['an add-on', () => {}, 'studio', 'PLAN_NOT_FOUND'],
    [
      'a plan for another type of profile',
      () => {},
      'business',
      'PLAN_NOT_FOR_PROFILE_TYPE',
    ],
    [
      'a plan with no yearly price for one paid by the year',
      () => hold('plus', 'year'),
      'monthly_only',
      'PRICE_NOT_FOUND',
    ],
    ['a plan in another currency', () => {}, 'dollars', 'PRICE_NOT_FOUND'],
    [
      'a plan with the badge without a verified identity',
      () => (payer.identityVerifiedAt = null),
      'badge',
      'IDENTITY_VERIFICATION_REQUIRED',
    ],
  ])(
    'refuses %s, and asks the provider for nothing',
    async (_l, set, to, errorCode) => {
      set();
      await expect(up(to)).rejects.toMatchObject({ errorCode });
      await expect(
        services.changes.previewPlanChange('u_1', 'prof_1', to),
      ).rejects.toMatchObject({ errorCode });
      expect(stripe.getSubscriptionWithInvoice).not.toHaveBeenCalled();
    },
  );

  it('asks of a higher-priced plan what is asked of a new one', async () => {
    stripe.assertPaymentsEnabled.mockRejectedValue(
      Object.assign(new Error('paused'), { errorCode: 'PAYMENTS_PAUSED' }),
    );
    await expect(up('creator')).rejects.toMatchObject({
      errorCode: 'PAYMENTS_PAUSED',
    });
    payer.isTestAccount = true;
    await expect(up('creator')).rejects.not.toMatchObject({
      errorCode: 'PAYMENTS_PAUSED',
    });
    expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
  });

  it('one request at a time holds the change, for two minutes', async () => {
    row().moveClaimedAt = new Date(NOW.getTime() - 60_000);
    await expect(up('creator')).rejects.toMatchObject({
      errorCode: 'PLAN_CHANGE_IN_PROGRESS',
    });
    expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
    row().moveClaimedAt = new Date(NOW.getTime() - 121_000);
    await up('creator');
    expect(row().planId).toBe('creator');
  });

  it('a request read before another one changed the plan is refused', async () => {
    const read = prisma.platformSubscription.findFirst.getMockImplementation();
    prisma.platformSubscription.findFirst.mockImplementationOnce(
      async (args: Row) => {
        const found = await read(args);
        row().planId = 'monthly_only';
        return found;
      },
    );
    await expect(up('creator')).rejects.toMatchObject({
      errorCode: 'PLAN_CHANGE_IN_PROGRESS',
    });
    expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
  });

  // A change paid on the provider's page whose notice has not come yet.
  const paidElsewhere = (priceId: string, metadata: Row) => {
    mark(metadata);
    item().price = priceAt(priceId);
    item().current_period_start = seconds(NOW);
  };

  it('a plan just paid, still unknown to the row, is not put on the yearly price of the one it had', async () => {
    paidElsewhere('creator_month', { moved_to_plan: 'creator' });
    await expect(
      services.changes.switchPlanToYearly('u_1', 'prof_1'),
    ).rejects.toMatchObject({ errorCode: 'PLAN_CHANGE_OUTDATED' });
    expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
    expect(row()).toMatchObject({
      planId: 'creator',
      billingInterval: 'month',
      periodPriceCents: 1499,
      moveClaimedAt: null,
    });
  });

  it('a year just paid, still unknown to the row, is not exchanged for a month of another plan', async () => {
    paidElsewhere('plus_year', { moved_to_yearly: 'true' });
    await expect(
      services.changes.previewPlanChange('u_1', 'prof_1', 'creator'),
    ).rejects.toMatchObject({ errorCode: 'PLAN_CHANGE_OUTDATED' });
    hold('plus');
    paidElsewhere('plus_year', { moved_to_yearly: 'true' });
    await expect(up('creator')).rejects.toMatchObject({
      errorCode: 'PLAN_CHANGE_OUTDATED',
    });
    expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
    expect(row()).toMatchObject({ planId: 'plus', billingInterval: 'year' });
  });

  it.each([
    ['nothing was ever paid', () => null],
    [
      'its renewal waits for the charge, or was given up',
      () => paidInvoice({ periodEnd: PERIOD_START }),
    ],
  ])('a period nobody paid is not credited: %s', async (_label, lastPaid) => {
    stripe.latestPaidInvoice.mockImplementation(async () => lastPaid());
    await expect(
      services.changes.previewPlanChange('u_1', 'prof_1', 'creator'),
    ).rejects.toMatchObject({ errorCode: 'PLAN_RENEWING' });
    await expect(up('creator')).rejects.toMatchObject({
      errorCode: 'PLAN_RENEWING',
    });
    await expect(
      services.changes.switchPlanToYearly('u_1', 'prof_1'),
    ).rejects.toMatchObject({ errorCode: 'PLAN_RENEWING' });
    expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
    stripe.latestPaidInvoice.mockImplementation(async () => paidInvoice());
    await up('creator');
    expect(row().planId).toBe('creator');
  });

  it('waits for a payment of another move that may still go through', async () => {
    provider.pending_update = {
      subscription_items: [{ price: { id: 'plus_year' } }],
    };
    provider.latest_invoice = { status: 'open' };
    stripe.voidOpenInvoices.mockResolvedValueOnce(0);
    await expect(up('creator')).rejects.toMatchObject({
      errorCode: 'PLAN_CHANGE_IN_PROGRESS',
    });
    expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
  });

  it('a plan being withdrawn from is not changed, nor one being changed withdrawn from', async () => {
    row().withdrawalClaimedAt = new Date(NOW.getTime() - 60_000);
    await expect(up('creator')).rejects.toMatchObject({
      errorCode: 'PLAN_CHANGE_IN_PROGRESS',
    });
    Object.assign(row(), { withdrawalClaimedAt: null, moveClaimedAt: NOW });
    await expect(
      services.withdrawals.withdrawPlan('u_1', 'prof_1'),
    ).rejects.toMatchObject({
      errorCode: 'PLAN_CHANGE_IN_PROGRESS',
    });
    expect(row().withdrawalClaimedAt).toBeNull();
  });

  it('a plan withdrawn from meanwhile is not withdrawn from again', async () => {
    const read = { ...row() };
    row().withdrawnAt = NOW;
    vi.spyOn(prisma.platformSubscription, 'findFirst').mockResolvedValueOnce(
      read,
    );
    await services.withdrawals.withdrawPlan('u_1', 'prof_1');
    expect(row()).toMatchObject({ withdrawalClaimedAt: null });
  });

  it('a withdrawal read before the plan was changed refunds nothing of the plan it was', async () => {
    const read = { ...row() };
    Object.assign(row(), { planId: 'creator' });
    vi.spyOn(prisma.platformSubscription, 'findFirst').mockResolvedValueOnce(
      read,
    );
    await expect(
      services.withdrawals.withdrawPlan('u_1', 'prof_1'),
    ).rejects.toMatchObject({
      errorCode: 'PLAN_CHANGE_IN_PROGRESS',
    });
    expect(row()).toMatchObject({
      withdrawalClaimedAt: null,
      withdrawnAt: null,
    });
  });

  it('a withdrawal refused after the 14 days leaves the plan free to change', async () => {
    await expect(
      services.withdrawals.withdrawPlan('u_1', 'prof_1'),
    ).rejects.toMatchObject({
      errorCode: 'WITHDRAWAL_PERIOD_ENDED',
    });
    await up('creator');
    expect(row().planId).toBe('creator');
  });

  it('resumed with a lower-priced plan coming, the email says which one follows', async () => {
    hold('creator');
    await down('plus');
    row().cancelAtPeriodEnd = true;
    Object.assign(stripe, {
      resumeSubscription: vi.fn().mockResolvedValue(undefined),
    });
    emails.sendPlanResumedEmail = vi.fn().mockResolvedValue(undefined);
    await services.payments.resumePlan('u_1', 'prof_1');
    expect(emails.sendPlanResumedEmail).toHaveBeenCalledWith(
      'ana@example.com',
      'Creator',
      'ana',
      PERIOD_END,
      'Plus',
    );
  });

  it('a coming plan its request never saw answered is told by its notice, once', async () => {
    hold('creator');
    stripe.setNextSubscriptionPrice.mockImplementationOnce(
      async ({ priceId, metadata }: Row) => {
        mark(metadata);
        item().price = priceAt(priceId);
        throw new Error('no answer');
      },
    );
    await expect(down('plus')).rejects.toThrow('no answer');
    await notice();
    await notice();
    expect(row()).toMatchObject({ planId: 'creator', nextPlanId: 'plus' });
    expect(emails.sendPlanChangeComingEmail).toHaveBeenCalledTimes(1);
  });

  it('a claim that cannot be let go does not fail the change', async () => {
    const write =
      prisma.platformSubscription.updateMany.getMockImplementation();
    prisma.platformSubscription.updateMany.mockImplementation(
      async (args: Row) => {
        if (args.data.moveClaimedAt === null) throw new Error('db');
        return write(args);
      },
    );
    await up('creator');
    expect(row().planId).toBe('creator');
  });

  it('a plan the provider holds cancelled is brought in line, and nothing is charged', async () => {
    provider.cancel_at_period_end = true;
    await expect(up('creator')).rejects.toMatchObject({
      errorCode: 'ACTIVE_SUBSCRIPTION_EXISTS',
    });
    expect(row()).toMatchObject({ planId: 'plus', cancelAtPeriodEnd: true });
    expect(stripe.switchSubscriptionPrice).not.toHaveBeenCalled();
  });

  it('a subscription with no price at the provider is not changed', async () => {
    provider.items.data = [];
    await expect(up('creator')).rejects.toThrow(/no item whose price/);
  });

  it('a price the provider refuses for a running plan is said as that, not as an ended plan', async () => {
    const refused = Object.assign(new Error('No such price'), {
      type: 'StripeInvalidRequestError',
    });
    stripe.switchSubscriptionPrice.mockRejectedValue(refused);
    stripe.setNextSubscriptionPrice.mockRejectedValue(refused);
    await expect(up('creator')).rejects.toMatchObject({
      errorCode: 'PRICE_NOT_FOUND',
    });
    hold('creator');
    await expect(down('plus')).rejects.toMatchObject({
      errorCode: 'PRICE_NOT_FOUND',
    });
    Object.assign(row(), { nextPlanId: 'plus' });
    mark({
      next_plan: 'plus',
      next_plan_from: String(seconds(PERIOD_END)),
      price_before_next_plan: 'creator_month',
    });
    await expect(
      services.changes.keepPlan('u_1', 'prof_1'),
    ).rejects.toMatchObject({
      errorCode: 'PRICE_NOT_FOUND',
    });
    // Gone at the provider: that is an ended plan.
    hold('plus');
    stripe.getSubscription.mockRejectedValue(refused);
    await expect(up('creator')).rejects.toMatchObject({
      errorCode: 'SUBSCRIPTION_NOT_FOUND',
    });
    stripe.getSubscriptionWithInvoice.mockRejectedValue(refused);
    await expect(up('creator')).rejects.toMatchObject({
      errorCode: 'SUBSCRIPTION_NOT_FOUND',
    });
  });

  it('a price of a plan no change asked for leaves the plan of the row', async () => {
    item().price = priceAt('creator_month');
    await notice();
    expect(row().planId).toBe('plus');
    // A mark of one plan with the price of another.
    mark({ moved_to_plan: 'business' });
    await notice();
    expect(row().planId).toBe('plus');
  });
});
