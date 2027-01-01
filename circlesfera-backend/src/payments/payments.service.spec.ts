import { ErrorCode } from '@circlesfera/shared';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { SubscriptionStatus } from '@prisma/client';
import type Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PlanEmailsService } from '../email/plan-emails.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StripeService } from '../stripe/stripe.service.js';
import { StripeCheckoutService } from '../stripe/stripe-checkout.service.js';
import { StripeRefundsService } from '../stripe/stripe-refunds.service.js';
import { StripeSubscriptionsService } from '../stripe/stripe-subscriptions.service.js';
import { IdentityVerificationService } from '../users/identity-verification.service.js';
import { UsersService } from '../users/users.service.js';
import { DisputeEventsService } from './dispute-events.service.js';
import { PaymentEventsService } from './payment-events.service.js';
import { PaymentNoticesService } from './payment-notices.service.js';
import { PaymentsService } from './payments.service.js';
import { PlanChangeService } from './plan-change.service.js';
import { PlanStatusService } from './plan-status.service.js';
import { PlanWithdrawalService } from './plan-withdrawal.service.js';
import { RefundEventsService } from './refund-events.service.js';
import { mapStripeStatus } from './stripe-subscription.js';
import { StudioAddOnService } from './studio-add-on.service.js';
import { SubscriptionSyncService } from './subscription-sync.service.js';
import { unusedPartCents } from './unused-part.js';

// Whoever pays here is 18 or older with a verified identity, unless a test says
// otherwise; the rules are tested on their own (payer-age.policy.spec.ts).
const payerAge = vi.hoisted(() => ({
  assertPayerOfAge: vi.fn().mockResolvedValue(undefined),
  assertIdentityForBadge: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../common/policies/payer-age.policy.js', () => payerAge);

const sentry = vi.hoisted(() => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));
vi.mock('@sentry/nestjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/nestjs')>()),
  captureException: sentry.captureException,
  captureMessage: sentry.captureMessage,
}));

const asEvent = (event: unknown) => event as unknown as Stripe.Event;

// Where a notice writes a subscription's state: never over a row moved to
// the yearly price after the period the notice names started.
const written = (stripeSubscriptionId: string) => ({
  stripeSubscriptionId,
  OR: [
    { contractStartedAt: null },
    { contractStartedAt: { lte: expect.any(Date) } },
  ],
});

describe('PaymentsService', () => {
  let service: PaymentsService;
  let withdrawals: PlanWithdrawalService;
  let changes: PlanChangeService;
  let planStatus: PlanStatusService;
  let notices: PaymentNoticesService;
  let sync: SubscriptionSyncService;
  let studioAddOn: StudioAddOnService;
  let prisma: PrismaService;

  // The bank gave back to the buyer the money of ads that were shown.
  const takenBack = () => {
    prisma.paymentDispute.findMany = vi
      .fn()
      .mockResolvedValue([{ transaction: { adPaymentId: 'ad-1' } }]);
    prisma.adCampaignPayment.findMany = vi
      .fn()
      .mockResolvedValue([
        { status: 'PAID', budgetCents: 1000, refundBudgetCents: 600 },
      ]);
  };
  let eventEmitter: { emit: ReturnType<typeof vi.fn> };
  let emailService: any;
  let stripeService: any;
  let usersService: any;
  let identity: { handleIdentityWebhook: ReturnType<typeof vi.fn> };
  let paymentEvents: {
    handleCheckoutSessionCompleted: ReturnType<typeof vi.fn>;
    handleCheckoutSessionExpired: ReturnType<typeof vi.fn>;
  };
  let refundEvents: {
    handleChargeRefunded: ReturnType<typeof vi.fn>;
    handleRefundFailed: ReturnType<typeof vi.fn>;
  };
  let disputeEvents: {
    applyDisputeToPayment: ReturnType<typeof vi.fn>;
    syncDispute: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaymentsService,
        PlanWithdrawalService,
        PlanChangeService,
        PlanStatusService,
        PaymentNoticesService,
        SubscriptionSyncService,
        StudioAddOnService,
        {
          provide: PrismaService,
          useValue: {
            webhookEvent: {
              findUnique: vi.fn(),
              findMany: vi.fn().mockResolvedValue([]),
              create: vi.fn().mockResolvedValue({}),
              upsert: vi.fn().mockResolvedValue({}),
              update: vi.fn().mockResolvedValue({}),
              updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
            transaction: {
              create: vi.fn(),
              findUnique: vi.fn(),
              findMany: vi.fn().mockResolvedValue([]),
              update: vi.fn(),
            },
            promotion: { update: vi.fn(), updateMany: vi.fn() },
            platformSubscription: {
              upsert: vi.fn(),
              updateMany: vi.fn(),
              findFirst: vi.fn(),
              findMany: vi.fn().mockResolvedValue([]),
              update: vi.fn(),
              count: vi.fn().mockResolvedValue(0),
            },
            creatorSubscription: {
              updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            },
            paymentDispute: { findMany: vi.fn().mockResolvedValue([]) },
            adCampaignPayment: { findMany: vi.fn().mockResolvedValue([]) },
            platformPlan: {
              findUnique: vi.fn(),
              findFirst: vi.fn(),
              findMany: vi.fn().mockResolvedValue([]),
            },
            user: {
              update: vi.fn(),
              updateMany: vi.fn().mockResolvedValue({ count: 1 }),
              findUnique: vi.fn(),
              findFirst: vi.fn(),
            },
            profile: {
              findFirst: vi
                .fn()
                .mockResolvedValue({ id: 'prof_1', accountType: 'PERSONAL' }),
            },
            $transaction: vi.fn((callback) => callback(prisma)),
          },
        },
        {
          provide: StripeService,
          useValue: {
            getSubscription: vi.fn(),
            getChargeCustomerId: vi.fn(),
            getChargeOfPayment: vi.fn(),
            getRefundsOf: vi
              .fn()
              .mockResolvedValue({ refundedCents: 0, someFailed: false }),
            cancelSubscription: vi.fn().mockResolvedValue(undefined),
            resumeSubscription: vi.fn().mockResolvedValue(undefined),
            createCustomer: vi.fn(),
            assertPaymentsEnabled: vi.fn().mockResolvedValue(undefined),
            createCheckoutSession: vi.fn(),
            listOpenCheckoutSessions: vi.fn().mockResolvedValue([]),
            expireCheckoutSession: vi.fn().mockResolvedValue(undefined),
            endSubscriptionNow: vi.fn().mockResolvedValue(undefined),
            latestPaidInvoice: vi.fn().mockResolvedValue(null),
            paidInvoices: vi.fn().mockResolvedValue([]),
            refundSubscriptionPayment: vi
              .fn()
              .mockResolvedValue({ refund: null, refundedCents: 0 }),
            createPortalSession: vi.fn(),
            constructEvent: vi.fn(),
          },
        },
        { provide: StripeCheckoutService, useExisting: StripeService },
        { provide: StripeRefundsService, useExisting: StripeService },
        { provide: StripeSubscriptionsService, useExisting: StripeService },
        {
          provide: EventEmitter2,
          useValue: { emit: vi.fn() },
        },
        {
          provide: PlanEmailsService,
          useValue: {
            sendSubscriptionStartedEmail: vi.fn(),
            sendSubscriptionReceipt: vi.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: UsersService,
          useValue: { syncUserTier: vi.fn() },
        },
        {
          provide: IdentityVerificationService,
          useValue: { handleIdentityWebhook: vi.fn() },
        },
        {
          provide: ConfigService,
          useValue: {
            get: vi.fn().mockReturnValue('http://localhost:5173'),
          },
        },
        {
          provide: PaymentEventsService,
          useValue: {
            handleCheckoutSessionCompleted: vi
              .fn()
              .mockResolvedValue(undefined),
            handleCheckoutSessionExpired: vi.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: RefundEventsService,
          useValue: {
            handleChargeRefunded: vi.fn().mockResolvedValue(undefined),
            handleRefundFailed: vi.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: DisputeEventsService,
          useValue: {
            applyDisputeToPayment: vi.fn().mockResolvedValue(undefined),
            syncDispute: vi.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    service = module.get<PaymentsService>(PaymentsService);
    withdrawals = module.get(PlanWithdrawalService);
    changes = module.get(PlanChangeService);
    planStatus = module.get(PlanStatusService);
    notices = module.get(PaymentNoticesService);
    sync = module.get(SubscriptionSyncService);
    studioAddOn = module.get(StudioAddOnService);
    prisma = module.get<PrismaService>(PrismaService);
    eventEmitter = module.get(EventEmitter2);
    emailService = module.get<PlanEmailsService>(PlanEmailsService);
    stripeService = module.get<StripeService>(StripeService);
    usersService = module.get<UsersService>(UsersService);
    identity = module.get(IdentityVerificationService);
    paymentEvents = module.get(PaymentEventsService);
    refundEvents = module.get(RefundEventsService);
    disputeEvents = module.get(DisputeEventsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('mapStripeStatus', () => {
    it('maps all standard and edge stripe statuses correctly', () => {
      const map = mapStripeStatus;
      expect(map('active')).toBe(SubscriptionStatus.ACTIVE);
      expect(map('trialing')).toBe(SubscriptionStatus.TRIALING);
      // Still being tried again, and no longer.
      expect(map('past_due')).toBe(SubscriptionStatus.PAST_DUE);
      expect(map('unpaid')).toBe(SubscriptionStatus.UNPAID);
      expect(map('incomplete')).toBe(SubscriptionStatus.INCOMPLETE);
      expect(map('incomplete_expired')).toBe(SubscriptionStatus.EXPIRED);
      expect(map('canceled')).toBe(SubscriptionStatus.CANCELLED);
      // A state not known here gives nothing.
      expect(map('paused')).toBe(SubscriptionStatus.UNPAID);
      expect(map('unknown_status')).toBe(SubscriptionStatus.UNPAID);
    });
  });

  describe('getLedgerCsv', () => {
    const tx = (over: object) => ({
      id: 'tx_1',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      type: 'PROMOTION_PAYMENT',
      amount: 500,
      currency: 'EUR',
      status: 'COMPLETED',
      senderId: 'user_1',
      description: 'A "special" promotion',
      // 5 € plus 21% VAT.
      vatCents: 105,
      refundedCents: 0,
      takenBackCents: 0,
      ...over,
    });

    it('gives a person what they paid, refunds included, in euros', async () => {
      prisma.transaction.findMany = vi.fn().mockResolvedValue([
        tx({}),
        tx({
          id: 'tx_2',
          type: 'STRIPE_SUBSCRIPTION',
          amount: 1999,
          vatCents: 0,
          refundedCents: 999,
          takenBackCents: 400,
          description: null,
        }),
        tx({
          id: 'tx_3',
          amount: -500,
          vatCents: 0,
          status: 'REFUNDED',
          description: null,
        }),
      ]);

      const csv = await service.getLedgerCsv('user_1');

      expect(prisma.transaction.findMany).toHaveBeenCalledWith({
        where: { senderId: 'user_1' },
        orderBy: { createdAt: 'desc' },
      });
      expect(csv.split('\n')).toEqual([
        'ID,Date,Type,Direction,Amount,Tax,Refunded,Returned by bank,Currency,Status,Description',
        '"tx_1","2026-01-01T00:00:00.000Z","PROMOTION_PAYMENT","SENT","5.00","1.05","0.00","0.00","EUR","COMPLETED","A ""special"" promotion"',
        '"tx_2","2026-01-01T00:00:00.000Z","STRIPE_SUBSCRIPTION","SENT","19.99","0.00","9.99","4.00","EUR","COMPLETED",""',
        '"tx_3","2026-01-01T00:00:00.000Z","PROMOTION_PAYMENT","REFUND","-5.00","0.00","0.00","0.00","EUR","REFUNDED",""',
      ]);
    });

    it("never names the other party in a person's own record", async () => {
      prisma.transaction.findMany = vi
        .fn()
        .mockResolvedValue([tx({ sender: { email: 'sender@test.com' } })]);

      const csv = await service.getLedgerCsv('user_1');

      expect(csv).not.toContain('@test.com');
      expect(csv).not.toContain('user_2');
    });

    it('gives staff every transaction with who paid it, in euros', async () => {
      prisma.transaction.findMany = vi.fn().mockResolvedValue([
        tx({ sender: { email: 'sender@test.com' } }),
        tx({
          id: 'tx_2',
          type: 'PROMOTION_PAYMENT',
          amount: 1000,
          vatCents: 0,
          sender: null,
          description: null,
        }),
      ]);

      const csv = await service.getLedgerCsv();

      expect(prisma.transaction.findMany).toHaveBeenCalledWith({
        where: undefined,
        orderBy: { createdAt: 'desc' },
        include: {
          sender: { select: { email: true } },
        },
      });
      expect(csv.split('\n')).toEqual([
        'ID,Date,Type,Amount,Tax,Refunded,Returned by bank,Currency,Status,Sender,Description',
        '"tx_1","2026-01-01T00:00:00.000Z","PROMOTION_PAYMENT","5.00","1.05","0.00","0.00","EUR","COMPLETED","sender@test.com","A ""special"" promotion"',
        '"tx_2","2026-01-01T00:00:00.000Z","PROMOTION_PAYMENT","10.00","0.00","0.00","0.00","EUR","COMPLETED","SYSTEM",""',
      ]);
    });

    it.each([
      '=HYPERLINK("x")',
      '+1',
      '-1',
      '@SUM(A1)',
      '\tlead',
      '\rlead',
      '\nlead',
    ])(
      'writes a text that starts like a formula (%s) as text',
      async (text) => {
        prisma.transaction.findMany = vi
          .fn()
          .mockResolvedValue([
            tx({ description: text, sender: { email: text } }),
          ]);

        // Whole files: a text may hold a line break of its own.
        const own = await service.getLedgerCsv('user_1');
        const staff = await service.getLedgerCsv();

        const quoted = `"'${text.replace(/"/g, '""')}"`;
        expect(own.endsWith(`"COMPLETED",${quoted}`)).toBe(true);
        expect(staff).toContain(`"COMPLETED",${quoted},${quoted}`);
      },
    );
  });

  describe('findAllPlans', () => {
    it('queries active platform plans ordered by priceCents asc', async () => {
      prisma.platformPlan.findMany = vi.fn().mockResolvedValue([
        { id: 'p1', name: 'Starter', priceCents: 1000, isActive: true },
        { id: 'p2', name: 'Pro', priceCents: 2500, isActive: true },
      ]);

      const plans = await service.findAllPlans();
      expect(plans).toHaveLength(2);
      expect(prisma.platformPlan.findMany).toHaveBeenCalledWith({
        where: { isActive: true },
        orderBy: { priceCents: 'asc' },
      });
    });
  });

  describe('createCheckout and ensureStripeCustomer', () => {
    it('opens no plan checkout when whoever pays is not 18 or older', async () => {
      payerAge.assertPayerOfAge.mockRejectedValueOnce(
        Object.assign(new Error('under age'), { errorCode: 'PAYER_UNDER_AGE' }),
      );
      await expect(
        service.createCheckout('u_1', 'plan_1', 'MONTHLY', 'prof_1'),
      ).rejects.toMatchObject({ errorCode: 'PAYER_UNDER_AGE' });
      expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
    });

    it('opens no checkout of a plan with the badge without a verified identity', async () => {
      payerAge.assertIdentityForBadge.mockRejectedValueOnce(
        Object.assign(new Error('no identity'), {
          errorCode: 'IDENTITY_VERIFICATION_REQUIRED',
        }),
      );
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u_1',
        email: 'u@example.com',
        stripeCustomerId: 'cus_1',
        platformSubscriptions: [],
      });
      prisma.profile.findFirst = vi
        .fn()
        .mockResolvedValue({ id: 'prof_1', accountType: 'PERSONAL' });
      prisma.platformPlan.findFirst = vi.fn().mockResolvedValue({
        id: 'plan_1',
        name: 'Verified',
        stripePriceId: 'price_m',
        features: ['verified_badge'],
      });
      await expect(
        service.createCheckout('u_1', 'plan_1', 'MONTHLY', 'prof_1'),
      ).rejects.toMatchObject({ errorCode: 'IDENTITY_VERIFICATION_REQUIRED' });
      expect(payerAge.assertIdentityForBadge).toHaveBeenCalledWith(
        expect.anything(),
        'u_1',
        ['verified_badge'],
      );
      expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
    });

    it('throws USER_NOT_FOUND when user does not exist', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue(null);
      await expect(
        service.createCheckout('u_none', 'plan_1', 'MONTHLY', 'prof_1'),
      ).rejects.toThrow('User not found');
    });

    it('sells no plan to whoever has with them the money of advertising that was shown', async () => {
      takenBack();
      await expect(
        service.createCheckout('u_1', 'plan_1', 'MONTHLY', 'prof_1'),
      ).rejects.toMatchObject({ errorCode: 'PAYMENT_TAKEN_BACK' });
      expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
    });

    it('throws PLAN_NOT_FOUND when plan does not exist', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u_1',
        platformSubscriptions: [],
      });
      prisma.platformPlan.findFirst = vi.fn().mockResolvedValue(null);

      await expect(
        service.createCheckout('u_1', 'plan_none', 'MONTHLY', 'prof_1'),
      ).rejects.toThrow('Plan not found');
    });

    it('only looks for the plan among the ones on sale', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u_1',
        platformSubscriptions: [],
      });
      prisma.platformPlan.findFirst = vi.fn().mockResolvedValue(null);

      await expect(
        service.createCheckout('u_1', 'plan_off_sale', 'MONTHLY', 'prof_1'),
      ).rejects.toThrow('Plan not found');

      expect(prisma.platformPlan.findFirst).toHaveBeenCalledWith({
        where: expect.objectContaining({ isActive: true }),
      });
    });

    it('throws BadRequest ACTIVE_SUBSCRIPTION_EXISTS when already subscribed to the same plan', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u_1',
        platformSubscriptions: [
          {
            planId: 'plan_1',
            plan: { name: 'Premium', features: [] },
            profileId: 'prof_1',
            status: SubscriptionStatus.ACTIVE,
          },
        ],
      });
      prisma.platformPlan.findFirst = vi.fn().mockResolvedValue({
        features: [],
        id: 'plan_1',
        stripePriceId: 'price_monthly',
      });

      // Managed and cancelled in the app, never in the provider's portal.
      await expect(
        service.createCheckout('u_1', 'plan_1', 'MONTHLY', 'prof_1'),
      ).rejects.toThrow(
        'You already have an active subscription to this plan. Manage or cancel it in Settings → Subscription.',
      );
    });

    it('throws Conflict ACTIVE_SUBSCRIPTION_EXISTS when subscribed to a different active plan', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u_1',
        platformSubscriptions: [
          {
            planId: 'plan_diff',
            plan: { name: 'Premium', features: [] },
            profileId: 'prof_1',
            status: SubscriptionStatus.ACTIVE,
          },
        ],
      });
      prisma.platformPlan.findFirst = vi.fn().mockResolvedValue({
        features: [],
        id: 'plan_1',
        stripePriceId: 'price_monthly',
      });

      await expect(
        service.createCheckout('u_1', 'plan_1', 'MONTHLY', 'prof_1'),
      ).rejects.toThrow(
        'This profile already has an active platform plan. Cancel it in Settings → Subscription before starting another.',
      );
    });

    it('never sends anyone to the billing portal to cancel or change a plan', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u_1',
        platformSubscriptions: [
          {
            planId: 'plan_1',
            plan: { name: 'Premium', features: [] },
            profileId: 'prof_1',
            status: SubscriptionStatus.ACTIVE,
          },
        ],
      });
      for (const planId of ['plan_1', 'plan_2']) {
        prisma.platformPlan.findFirst = vi.fn().mockResolvedValue({
          features: [],
          id: planId,
          stripePriceId: 'price_monthly',
        });
        await expect(
          service.createCheckout('u_1', planId, 'MONTHLY', 'prof_1'),
        ).rejects.not.toThrow(/portal/);
      }
    });

    it('throws error when requested billingCycle price is missing', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u_1',
        platformSubscriptions: [],
      });
      prisma.platformPlan.findFirst = vi.fn().mockResolvedValue({
        features: [],
        id: 'plan_1',
        stripePriceId: 'price_monthly',
        yearlyStripePriceId: null,
      });

      // Refused as the caller's to change, never a server error.
      await expect(
        service.createCheckout('u_1', 'plan_1', 'YEARLY', 'prof_1'),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.PRICE_NOT_FOUND,
        status: 400,
        message: 'Billing cycle YEARLY is not available for this plan',
      });
    });

    it('makes no customer in Stripe while payments are paused', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u_paused',
        email: 'paused@test.com',
        stripeCustomerId: null,
        platformSubscriptions: [],
      });
      prisma.platformPlan.findFirst = vi.fn().mockResolvedValue({
        features: [],
        id: 'plan_1',
        stripePriceId: 'price_monthly',
      });
      const paused = new Error('payments paused');
      stripeService.assertPaymentsEnabled.mockRejectedValueOnce(paused);

      await expect(
        service.createCheckout('u_paused', 'plan_1', 'MONTHLY', 'prof_1'),
      ).rejects.toBe(paused);
      expect(stripeService.createCustomer).not.toHaveBeenCalled();
      expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
    });

    it('deduplicates in-flight checkout requests for the same user, plan and cycle', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u_flight',
        email: 'flight@test.com',
        stripeCustomerId: 'cust_flight',
        platformSubscriptions: [],
      });
      prisma.platformPlan.findFirst = vi.fn().mockResolvedValue({
        features: [],
        id: 'plan_1',
        stripePriceId: 'price_monthly',
      });
      stripeService.createCheckoutSession.mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(() => resolve({ id: 'cs_flight' }), 10),
          ),
      );

      const promise1 = service.createCheckout(
        'u_flight',
        'plan_1',
        'MONTHLY',
        'prof_1',
      );
      const promise2 = service.createCheckout(
        'u_flight',
        'plan_1',
        'MONTHLY',
        'prof_1',
      );

      const [res1, res2] = await Promise.all([promise1, promise2]);
      expect(res1).toEqual({ id: 'cs_flight' });
      expect(res2).toEqual({ id: 'cs_flight' });
      expect(stripeService.createCheckoutSession).toHaveBeenCalledTimes(1);
    });

    describe('Edits Studio Pro is an add-on', () => {
      // An add-on as the catalog marks it; the name tells nothing.
      const isAddOn = (name: string) => name === 'Edits Studio Pro';
      const sub = (name: string, features: string[], over = {}) => ({
        planId: `plan_${name}`,
        profileId: 'prof_1',
        status: SubscriptionStatus.ACTIVE,
        cancelAtPeriodEnd: false,
        plan: { name, features, addOn: isAddOn(name) },
        ...over,
      });
      const holding = (subscriptions: object[]) => {
        prisma.user.findUnique = vi.fn().mockResolvedValue({
          id: 'u_1',
          email: 'u@test.com',
          stripeCustomerId: 'cust_1',
          platformSubscriptions: subscriptions,
        });
      };
      const buying = (name: string, features: string[]) => {
        prisma.platformPlan.findFirst = vi.fn().mockResolvedValue({
          id: 'plan_new',
          name,
          features,
          addOn: isAddOn(name),
          forAccountType: null,
          stripePriceId: 'price_new',
        });
      };
      const checkout = () =>
        service.createCheckout('u_1', 'plan_new', 'MONTHLY', 'prof_1');
      beforeEach(() => {
        prisma.profile.findFirst = vi
          .fn()
          .mockResolvedValue({ id: 'prof_1', accountType: 'CREATOR' });
        stripeService.createCheckoutSession.mockResolvedValue({
          url: 'https://checkout',
        });
      });

      it('is bought beside a Verified or Premium plan', async () => {
        holding([sub('Premium', ['verified_badge', 'priority_support'])]);
        buying('Edits Studio Pro', ['studio_pro']);

        await expect(checkout()).resolves.toEqual({ url: 'https://checkout' });
      });

      it('is bought by the year at its yearly price, and by the month at its monthly one', async () => {
        holding([sub('Premium', ['verified_badge'])]);
        prisma.platformPlan.findFirst = vi.fn().mockResolvedValue({
          id: 'plan_new',
          name: 'Edits Studio Pro',
          features: ['studio_pro'],
          addOn: true,
          forAccountType: null,
          stripePriceId: 'price_studio_month',
          yearlyStripePriceId: 'price_studio_year',
        });

        await service.createCheckout('u_1', 'plan_new', 'YEARLY', 'prof_1');
        expect(stripeService.createCheckoutSession).toHaveBeenLastCalledWith(
          expect.objectContaining({
            line_items: [{ price: 'price_studio_year', quantity: 1 }],
            metadata: expect.objectContaining({
              addOn: 'true',
              billingCycle: 'YEARLY',
            }),
          }),
          expect.anything(),
        );

        await service.createCheckout('u_1', 'plan_new', 'MONTHLY', 'prof_1');
        expect(stripeService.createCheckoutSession).toHaveBeenLastCalledWith(
          expect.objectContaining({
            line_items: [{ price: 'price_studio_month', quantity: 1 }],
          }),
          expect.anything(),
        );
      });

      it('is refused by the year while its yearly price is not at the provider', async () => {
        holding([]);
        buying('Edits Studio Pro', ['studio_pro']);

        await expect(
          service.createCheckout('u_1', 'plan_new', 'YEARLY', 'prof_1'),
        ).rejects.toThrow(
          'Billing cycle YEARLY is not available for this plan',
        );
        expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
      });

      it('is not bought on top of a plan that already includes it', async () => {
        holding([sub('Elite Creator', ['verified_badge', 'studio_pro'])]);
        buying('Edits Studio Pro', ['studio_pro']);

        await expect(checkout()).rejects.toThrow(
          'This profile already has Edits Studio Pro with its plan.',
        );
        expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
      });

      it.each(['PAST_DUE', 'UNPAID'])(
        'sends an add-on left %s to the billing portal, never a second checkout',
        async (status) => {
          holding([
            sub('Premium', ['verified_badge']),
            sub('Edits Studio Pro', ['studio_pro'], { status }),
          ]);
          buying('Edits Studio Pro', ['studio_pro']);

          await expect(checkout()).rejects.toThrow(
            'Edits Studio Pro has a payment due. Pay it in the billing portal.',
          );
          expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
        },
      );

      it.each(['PAST_DUE', 'UNPAID'])(
        'sends a plan left %s to the billing portal, never a second plan',
        async (status) => {
          holding([sub('Premium', ['verified_badge'], { status })]);
          buying('Elite Creator', ['verified_badge']);

          await expect(checkout()).rejects.toThrow(
            'This profile has a plan with a payment due. Pay it in the billing portal.',
          );
          expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
        },
      );

      it('is not bought beside a plan that includes it whose renewal is being tried again', async () => {
        holding([
          sub('Elite Creator', ['verified_badge', 'studio_pro'], {
            status: 'PAST_DUE',
          }),
        ]);
        buying('Edits Studio Pro', ['studio_pro']);

        await expect(checkout()).rejects.toThrow(
          'This profile already has Edits Studio Pro with its plan.',
        );
      });

      it('leaves one payment page open per Profile and kind: the older one of a plan is expired', async () => {
        holding([]);
        buying('Elite Creator', ['verified_badge']);
        stripeService.createCheckoutSession.mockResolvedValue({
          id: 'cs_new',
          created: 500,
          url: 'https://checkout',
        });
        // Pages opened before the add-on mark are told apart by their plan.
        // The add-on plans, as the catalog marks them.
        prisma.platformPlan.findMany = vi
          .fn()
          .mockResolvedValue([{ id: 'plan_studio' }]);
        const page = (
          id: string,
          metadata: object,
          created = 400,
          mode = 'subscription',
        ) => ({ id, mode, metadata, created });
        stripeService.listOpenCheckoutSessions.mockResolvedValue([
          page('cs_new', { profileId: 'prof_1', addOn: 'false' }, 500),
          page('cs_older_plan', { profileId: 'prof_1', addOn: 'false' }),
          page('cs_before_mark', { profileId: 'prof_1', planId: 'plan_old' }),
          page('cs_addon', { profileId: 'prof_1', addOn: 'true' }),
          page('cs_addon_before_mark', {
            profileId: 'prof_1',
            planId: 'plan_studio',
          }),
          page('cs_other_profile', { profileId: 'prof_2', addOn: 'false' }),
          page('cs_promotion', { profileId: 'prof_1' }, 400, 'payment'),
          // Opened at once in another tab, after this one: left alone, so
          // two pages never expire each other.
          page('cs_newer', { profileId: 'prof_1', addOn: 'false' }, 501),
        ]);

        await expect(checkout()).resolves.toMatchObject({ id: 'cs_new' });

        expect(stripeService.createCheckoutSession).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: expect.objectContaining({ addOn: 'false' }),
          }),
          expect.anything(),
        );
        expect(stripeService.listOpenCheckoutSessions).toHaveBeenCalledWith(
          'cust_1',
        );
        expect(
          stripeService.expireCheckoutSession.mock.calls.map(
            (call: unknown[]) => call[0],
          ),
        ).toEqual(['cs_older_plan', 'cs_before_mark']);
      });

      it('still opens the payment page when the older ones cannot be expired', async () => {
        holding([]);
        buying('Elite Creator', ['verified_badge']);
        stripeService.listOpenCheckoutSessions.mockRejectedValueOnce(
          new Error('down'),
        );

        await expect(checkout()).resolves.toEqual({ url: 'https://checkout' });
      });

      it('does not let a Profile with the add-on buy a second plan beside its plan', async () => {
        holding([
          sub('Premium', ['verified_badge']),
          sub('Edits Studio Pro', ['studio_pro']),
        ]);
        buying('Verified', ['verified_badge']);

        await expect(checkout()).rejects.toThrow(
          'This profile already has an active platform plan',
        );
      });

      it('lets a Profile with only the add-on choose a plan without it', async () => {
        holding([sub('Edits Studio Pro', ['studio_pro'])]);
        buying('Premium', ['verified_badge', 'priority_support']);

        await expect(checkout()).resolves.toEqual({ url: 'https://checkout' });
      });

      it('tells an add-on from a plan by its mark, never by its name', async () => {
        // A plan renamed like the add-on is still a plan: a second plan
        // beside the Profile's plan is refused.
        holding([sub('Premium', ['verified_badge'])]);
        prisma.platformPlan.findFirst = vi.fn().mockResolvedValue({
          id: 'plan_new',
          name: 'Edits Studio Pro',
          features: ['verified_badge'],
          addOn: false,
          forAccountType: null,
          stripePriceId: 'price_new',
        });
        await expect(checkout()).rejects.toThrow(
          'This profile already has an active platform plan',
        );

        // An add-on under any name is bought beside the plan.
        prisma.platformPlan.findFirst = vi.fn().mockResolvedValue({
          id: 'plan_new',
          name: 'Studio Pro (renamed)',
          features: ['studio_pro'],
          addOn: true,
          forAccountType: null,
          stripePriceId: 'price_new',
        });
        await expect(checkout()).resolves.toEqual({ url: 'https://checkout' });
        expect(stripeService.createCheckoutSession).toHaveBeenLastCalledWith(
          expect.objectContaining({
            metadata: expect.objectContaining({ addOn: 'true' }),
          }),
          expect.anything(),
        );
      });

      it('sells a plan that includes it to a Profile holding the add-on, which then ends with its unused part refunded', async () => {
        holding([sub('Edits Studio Pro', ['studio_pro'])]);
        buying('Elite Creator', ['verified_badge', 'studio_pro']);

        await expect(checkout()).resolves.toEqual({ url: 'https://checkout' });

        holding([
          sub('Edits Studio Pro', ['studio_pro'], { cancelAtPeriodEnd: true }),
        ]);
        await expect(checkout()).resolves.toEqual({ url: 'https://checkout' });
      });
    });

    describe('a plan belongs to one Profile', () => {
      const person = (subscriptions: object[] = []) => {
        prisma.user.findUnique = vi.fn().mockResolvedValue({
          id: 'u_1',
          email: 'u@test.com',
          stripeCustomerId: 'cust_1',
          platformSubscriptions: subscriptions,
        });
      };
      // The type of Profile each plan is for, as the catalog sets it.
      const FOR_TYPE: Record<string, string | null> = {
        'Elite Creator': 'CREATOR',
        Business: 'BUSINESS',
      };
      const plan = (name: string, forAccountType = FOR_TYPE[name] ?? null) => {
        prisma.platformPlan.findFirst = vi.fn().mockResolvedValue({
          features: [],
          id: 'plan_1',
          name,
          forAccountType,
          addOn: false,
          stripePriceId: 'price_monthly',
        });
      };
      const profileOfType = (accountType: string) => {
        prisma.profile.findFirst = vi
          .fn()
          .mockResolvedValue({ id: 'prof_1', accountType });
      };
      const checkout = () =>
        service.createCheckout('u_1', 'plan_1', 'MONTHLY', 'prof_1');
      beforeEach(() => {
        stripeService.createCheckoutSession.mockResolvedValue({
          url: 'https://checkout',
        });
      });

      it('lets a second Profile subscribe while another Profile of the person keeps its plan', async () => {
        person([
          {
            planId: 'plan_1',
            plan: { name: 'Premium', features: [] },
            profileId: 'prof_other',
            status: SubscriptionStatus.ACTIVE,
          },
        ]);
        plan('Premium');

        await expect(checkout()).resolves.toEqual({ url: 'https://checkout' });
        expect(stripeService.createCheckoutSession).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: expect.objectContaining({ profileId: 'prof_1' }),
          }),
          expect.anything(),
        );
      });

      it('records the consent to start the plan at once (Art. 108 wording), not the promotion one that gives up withdrawal', async () => {
        person();
        plan('Premium');

        await checkout();

        const [params] = stripeService.createCheckoutSession.mock.calls[0];
        expect(params.metadata).toMatchObject({
          plan_start_consent: 'accepted',
          plan_start_consent_version: '2026-2',
        });
        expect(params.metadata).not.toHaveProperty('withdrawal_consent');
      });

      it('looks for the Profile among those of the person, and refuses one of someone else or none at all', async () => {
        person();
        plan('Premium');
        prisma.profile.findFirst = vi.fn().mockResolvedValue(null);

        await expect(checkout()).rejects.toThrow('Profile not found');
        expect(prisma.profile.findFirst).toHaveBeenCalledWith({
          where: { id: 'prof_1', userId: 'u_1' },
          select: { id: true, accountType: true },
        });

        prisma.profile.findFirst = vi.fn();
        await expect(
          service.createCheckout('u_1', 'plan_1', 'MONTHLY'),
        ).rejects.toThrow('Profile not found');
        expect(prisma.profile.findFirst).not.toHaveBeenCalled();
        expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
      });

      it.each([
        ['Elite Creator', 'PERSONAL', 'CREATOR'],
        ['Elite Creator', 'BUSINESS', 'CREATOR'],
        ['Business', 'PERSONAL', 'BUSINESS'],
        ['Business', 'CREATOR', 'BUSINESS'],
      ])(
        'refuses %s for a %s Profile, saying which type it is for',
        async (name, type, required) => {
          person();
          plan(name);
          profileOfType(type);

          const error = await checkout().catch((e) => e);
          expect(error.errorCode).toBe('PLAN_NOT_FOR_PROFILE_TYPE');
          expect(error.getStatus()).toBe(400);
          expect(error.details).toEqual({ requiredAccountType: required });
          expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
        },
      );

      it.each([
        ['Premium', 'PERSONAL'],
        ['Premium', 'CREATOR'],
        ['Premium', 'BUSINESS'],
        ['Elite Creator', 'CREATOR'],
        ['Business', 'BUSINESS'],
      ])('lets a %s plan be bought for a %s Profile', async (name, type) => {
        person();
        plan(name);
        profileOfType(type);

        await expect(checkout()).resolves.toEqual({ url: 'https://checkout' });
      });

      it('takes the type of Profile a plan is for from the plan, never from its name', async () => {
        person();
        // A plan renamed, or named like another, follows what it is set to.
        plan('Business Lite', null);
        profileOfType('PERSONAL');
        await expect(checkout()).resolves.toEqual({ url: 'https://checkout' });

        plan('Verified', 'CREATOR');
        const error = await checkout().catch((e) => e);
        expect(error.errorCode).toBe('PLAN_NOT_FOR_PROFILE_TYPE');
      });
    });

    it('creates checkout session for yearly subscription with profileId and frontendUrl fallback', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u_year',
        email: 'year@test.com',
        stripeCustomerId: 'cust_year',
        platformSubscriptions: [],
      });
      prisma.platformPlan.findFirst = vi.fn().mockResolvedValue({
        features: [],
        id: 'plan_1',
        stripePriceId: 'price_monthly',
        yearlyStripePriceId: 'price_yearly',
      });
      stripeService.createCheckoutSession.mockResolvedValue({
        url: 'https://checkout.yearly',
      });

      const res = await service.createCheckout(
        'u_year',
        'plan_1',
        'YEARLY',
        'prof_1',
      );
      expect(res).toEqual({ url: 'https://checkout.yearly' });
      expect(stripeService.createCheckoutSession).toHaveBeenCalledWith(
        expect.objectContaining({
          customer: 'cust_year',
          line_items: [{ price: 'price_yearly', quantity: 1 }],
          mode: 'subscription',
          metadata: expect.objectContaining({
            userId: 'u_year',
            planId: 'plan_1',
            billingCycle: 'YEARLY',
            profileId: 'prof_1',
          }),
          // The subscription says whose plan it is, before its notice
          // arrives.
          subscription_data: {
            metadata: expect.objectContaining({
              userId: 'u_year',
              planId: 'plan_1',
              profileId: 'prof_1',
            }),
          },
        }),
        expect.objectContaining({
          // The consent wording and the parameters are part of the key: a
          // key used with earlier parameters is not reused with these. The
          // minute keeps a retry on the same page and a purchase made again
          // later on a new one.
          idempotencyKey: expect.stringMatching(
            /^checkout_sub_meta_2026-2_u_year:prof_1:plan_1:YEARLY:\d+$/,
          ),
        }),
      );
      // Whoever pays is 18 or older.
      expect(payerAge.assertPayerOfAge).toHaveBeenCalledWith(
        expect.anything(),
        'u_year',
      );
    });

    it('asks the provider to add the VAT due, from the billing address it asks for', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u_vat',
        email: 'vat@test.com',
        stripeCustomerId: 'cust_vat',
        platformSubscriptions: [],
      });
      prisma.platformPlan.findFirst = vi.fn().mockResolvedValue({
        features: [],
        id: 'plan_1',
        stripePriceId: 'price_monthly',
      });
      stripeService.createCheckoutSession.mockResolvedValue({
        url: 'https://checkout.vat',
      });

      await service.createCheckout('u_vat', 'plan_1', 'MONTHLY', 'prof_1');

      expect(stripeService.createCheckoutSession).toHaveBeenCalledWith(
        expect.objectContaining({
          automatic_tax: { enabled: true },
          billing_address_collection: 'required',
          customer_update: { address: 'auto', name: 'auto' },
        }),
        expect.anything(),
      );
    });

    it('says so in the log and lets the person try again when the provider refuses the checkout', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u_year',
        email: 'year@test.com',
        stripeCustomerId: 'cust_year',
        platformSubscriptions: [],
      });
      prisma.platformPlan.findFirst = vi.fn().mockResolvedValue({
        features: [],
        id: 'plan_1',
        stripePriceId: 'price_monthly',
        yearlyStripePriceId: 'price_yearly',
      });
      const logged = vi
        .spyOn(
          (service as unknown as { logger: { error: () => void } }).logger,
          'error',
        )
        .mockImplementation(() => {});
      const attempt = () =>
        service.createCheckout('u_year', 'plan_1', 'YEARLY', 'prof_1');

      stripeService.createCheckoutSession.mockRejectedValueOnce(
        new Error('provider down'),
      );
      await expect(attempt()).rejects.toThrow('provider down');
      expect(logged).toHaveBeenCalledWith(
        expect.stringContaining('provider down'),
      );

      // What is refused is not always an error.
      stripeService.createCheckoutSession.mockRejectedValueOnce('refused');
      await expect(attempt()).rejects.toBe('refused');
      expect(logged).toHaveBeenLastCalledWith(
        expect.stringContaining('refused'),
      );

      // The failed attempt is not kept: the next one asks the provider again.
      stripeService.createCheckoutSession.mockResolvedValueOnce({
        url: 'https://checkout.again',
      });
      await expect(attempt()).resolves.toEqual({
        url: 'https://checkout.again',
      });
      logged.mockRestore();
    });

    it('ensureStripeCustomer returns existing stripeCustomerId immediately', async () => {
      const res = await service.ensureStripeCustomer({
        id: 'u1',
        email: 'u1@test.com',
        stripeCustomerId: 'cust_direct',
      });
      expect(res).toBe('cust_direct');
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('ensureStripeCustomer returns stripeCustomerId from fresh DB lookup if found', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u1',
        email: 'u1@test.com',
        stripeCustomerId: 'cust_db',
      });

      const res = await service.ensureStripeCustomer({
        id: 'u1',
        email: 'u1@test.com',
        stripeCustomerId: null,
      });
      expect(res).toBe('cust_db');
      expect(stripeService.createCustomer).not.toHaveBeenCalled();
    });

    it('ensureStripeCustomer throws BadRequest when customer creation fails', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u1',
        email: 'u1@test.com',
        stripeCustomerId: null,
      });
      stripeService.createCustomer.mockResolvedValue(null);

      await expect(
        service.ensureStripeCustomer({ id: 'u1', email: 'u1@test.com' }),
      ).rejects.toThrow('Stripe customer creation failed');
    });

    it('ensureStripeCustomer handles concurrent race condition when another worker updated DB', async () => {
      prisma.user.findUnique = vi
        .fn()
        .mockResolvedValueOnce({
          id: 'u1',
          email: 'u1@test.com',
          stripeCustomerId: null,
        })
        .mockResolvedValueOnce({ stripeCustomerId: 'cust_canonical' });
      stripeService.createCustomer.mockResolvedValue({ id: 'cust_race' });
      prisma.user.updateMany = vi.fn().mockResolvedValue({ count: 0 });

      const res = await service.ensureStripeCustomer({
        id: 'u1',
        email: 'u1@test.com',
      });
      expect(res).toBe('cust_canonical');
    });

    it('ensureStripeCustomer creates new customer and saves to DB when updateResult.count === 1', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u_new',
        email: 'new@test.com',
        stripeCustomerId: null,
      });
      stripeService.createCustomer.mockResolvedValue({ id: 'cust_brand_new' });
      prisma.user.updateMany = vi.fn().mockResolvedValue({ count: 1 });

      const res = await service.ensureStripeCustomer({
        id: 'u_new',
        email: 'new@test.com',
      });
      expect(res).toBe('cust_brand_new');
      expect(prisma.user.updateMany).toHaveBeenCalledWith({
        where: { id: 'u_new', stripeCustomerId: null },
        data: { stripeCustomerId: 'cust_brand_new' },
      });
    });
  });

  describe('cancelPlan', () => {
    const plan = (over: Record<string, unknown> = {}) => ({
      id: 'sub_1',
      planId: 'plan_pro',
      stripeSubscriptionId: 'stripe_sub_1',
      status: SubscriptionStatus.ACTIVE,
      createdAt: new Date('2026-10-01T00:00:00.000Z'),
      currentPeriodStart: new Date('2026-10-01T00:00:00.000Z'),
      currentPeriodEnd: new Date('2026-11-01T00:00:00.000Z'),
      cancelAtPeriodEnd: false,
      plan: {
        id: 'plan_pro',
        name: 'Pro',
        priceCents: 2000,
        currency: 'EUR',
        features: [],
      },
      profile: { username: 'ana' },
      ...over,
    });

    it('cancels at the end of the period paid, marks it, and emails the payer', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(plan());
      prisma.user.findUnique = vi
        .fn()
        .mockResolvedValue({ email: 'ana@example.com' });
      const stripe = stripeService;
      const email = emailService;
      email.sendPlanCancelledEmail = vi.fn().mockResolvedValue(undefined);

      await service.cancelPlan('u_1', 'prof_1');

      // Only the person who pays, for the Profile in use; a plan left unpaid
      // can be cancelled too.
      expect(prisma.platformSubscription.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            userId: 'u_1',
            profileId: 'prof_1',
            status: {
              in: [
                SubscriptionStatus.ACTIVE,
                SubscriptionStatus.TRIALING,
                SubscriptionStatus.PAST_DUE,
                SubscriptionStatus.UNPAID,
              ],
            },
          }),
        }),
      );
      expect(stripe.cancelSubscription).toHaveBeenCalledWith(
        'stripe_sub_1',
        true,
      );
      expect(prisma.platformSubscription.update).toHaveBeenCalledWith({
        where: { id: 'sub_1' },
        data: { cancelAtPeriodEnd: true },
      });
      expect(email.sendPlanCancelledEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'Pro',
        'ana',
        new Date('2026-11-01T00:00:00.000Z'),
      );
    });

    it('cancels the add-on, not the plan, when asked for the add-on', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(plan());
      prisma.user.findUnique = vi.fn().mockResolvedValue({ email: null });

      await service.cancelPlan('u_1', 'prof_1', true);

      expect(
        vi.mocked(prisma.platformSubscription.findFirst).mock.calls[0][0]
          ?.where,
      ).toMatchObject({ profileId: 'prof_1', addOn: true });
    });

    it('a failed email does not undo the cancellation, and a payer with no email gets none', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(plan());
      prisma.user.findUnique = vi
        .fn()
        .mockResolvedValueOnce({ email: 'ana@example.com' })
        .mockResolvedValueOnce({ email: null });
      emailService.sendPlanCancelledEmail = vi
        .fn()
        .mockRejectedValueOnce(new Error('mail down'));

      await service.cancelPlan('u_1', 'prof_1');
      expect(prisma.platformSubscription.update).toHaveBeenCalledTimes(1);

      prisma.platformSubscription.findFirst = vi
        .fn()
        .mockResolvedValue(plan({ profile: null }));
      await service.cancelPlan('u_1', 'prof_1');
      expect(emailService.sendPlanCancelledEmail).toHaveBeenCalledTimes(1);
    });

    it('a failure finding the payer does not turn the cancellation into an error', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(plan());
      prisma.user.findUnique = vi.fn().mockRejectedValue(new Error('db'));

      await expect(service.cancelPlan('u_1', 'prof_1')).resolves.toBeDefined();
      expect(stripeService.cancelSubscription).toHaveBeenCalled();
      expect(prisma.platformSubscription.update).toHaveBeenCalled();
    });

    it('without a Profile in use there is no plan to cancel', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(null);

      await expect(service.cancelPlan('u_1', '')).rejects.toMatchObject({
        errorCode: 'SUBSCRIPTION_NOT_FOUND',
      });
      expect(prisma.platformSubscription.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ profileId: '__no_profile__' }),
        }),
      );
    });

    it('a plan already cancelled is not cancelled or emailed again', async () => {
      prisma.platformSubscription.findFirst = vi
        .fn()
        .mockResolvedValue(plan({ cancelAtPeriodEnd: true }));
      const stripe = stripeService;
      const email = emailService;
      email.sendPlanCancelledEmail = vi.fn();

      const res = await service.cancelPlan('u_1', 'prof_1');

      expect(stripe.cancelSubscription).not.toHaveBeenCalled();
      expect(email.sendPlanCancelledEmail).not.toHaveBeenCalled();
      expect(res.subscription?.cancelAtPeriodEnd).toBe(true);
    });

    it('refuses when the Profile in use has no plan the person pays', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(null);

      await expect(service.cancelPlan('u_1', 'prof_1')).rejects.toMatchObject({
        errorCode: 'SUBSCRIPTION_NOT_FOUND',
      });
    });

    it('nothing is marked when the payment provider refuses', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(plan());
      const stripe = stripeService;
      vi.mocked(stripe.cancelSubscription).mockRejectedValueOnce(
        new Error('stripe down'),
      );

      await expect(service.cancelPlan('u_1', 'prof_1')).rejects.toThrow(
        'stripe down',
      );
      expect(prisma.platformSubscription.update).not.toHaveBeenCalled();
    });

    it('a plan the provider already ended is answered as gone, and other failures pass through', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(plan());
      vi.mocked(stripeService.cancelSubscription).mockRejectedValueOnce(
        Object.assign(new Error('gone'), { type: 'StripeInvalidRequestError' }),
      );
      stripeService.getSubscription.mockRejectedValueOnce(new Error('down'));

      await expect(service.cancelPlan('u_1', 'prof_1')).rejects.toMatchObject({
        errorCode: 'SUBSCRIPTION_NOT_FOUND',
      });
      expect(prisma.platformSubscription.update).not.toHaveBeenCalled();

      vi.mocked(stripeService.cancelSubscription).mockRejectedValueOnce(
        Object.assign(new Error('rate limited'), {
          type: 'StripeRateLimitError',
        }),
      );
      await expect(service.cancelPlan('u_1', 'prof_1')).rejects.toThrow(
        'rate limited',
      );
    });
  });

  describe('withdrawPlan', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const _MINUTE = 60 * 1000;
    // Bought on 1 November; a 30-day period; today is 11 November: 10 days
    // used, 20 left.
    const boughtAt = new Date('2026-11-01T00:00:00.000Z');
    const periodEnd = new Date('2026-12-01T00:00:00.000Z');
    const today = new Date('2026-11-11T00:00:00.000Z');
    const seconds = (date: Date) => date.getTime() / 1000;
    type Row = Record<string, any>;
    let row: Row;
    const plan = (over: Row = {}): Row => ({
      id: 'sub_1',
      userId: 'u_1',
      planId: 'plan_pro',
      profileId: 'prof_1',
      stripeSubscriptionId: 'stripe_sub_1',
      status: SubscriptionStatus.ACTIVE,
      createdAt: boughtAt,
      providerStartedAt: boughtAt,
      currentPeriodStart: boughtAt,
      currentPeriodEnd: periodEnd,
      cancelAtPeriodEnd: false,
      withdrawnAt: null,
      withdrawalRefundCents: null,
      withdrawalRefundId: null,
      withdrawalFinishedAt: null,
      plan: {
        id: 'plan_pro',
        name: 'Pro',
        priceCents: 999,
        currency: 'eur',
        features: [],
      },
      profile: { username: 'ana' },
      ...over,
    });
    const invoice = (over: Row = {}) => ({
      id: 'in_1',
      totalCents: 999,
      amountPaidCents: 999,
      paidCents: 999,
      currency: 'eur',
      periodStart: boughtAt,
      periodEnd,
      paymentIntentId: 'pi_1',
      ...over,
    });
    const ended = {
      id: 'stripe_sub_1',
      status: 'canceled',
      cancel_at_period_end: false,
      start_date: seconds(boughtAt),
      items: {
        data: [
          {
            current_period_start: seconds(boughtAt),
            current_period_end: seconds(today),
          },
        ],
      },
    };
    const running = { ...ended, status: 'active' };
    // What the provider's refund of a payment gives back: the refund, and
    // what stands refunded on the payment for the subscription.
    const refunded = (over: Row = {}) => {
      const refund = {
        id: 're_1',
        amount: 666,
        currency: 'eur',
        status: 'succeeded',
        ...over,
      };
      return { refund, refundedCents: refund.amount };
    };
    // Where the request marks the row.
    const markCall = () =>
      vi
        .mocked(prisma.platformSubscription.updateMany)
        .mock.calls.find(
          ([args]) => (args as Row).data?.withdrawnAt !== undefined,
        );
    const order = (fn: { mock: { invocationCallOrder: number[] } }) =>
      fn.mock.invocationCallOrder[0];
    const markOrder = () => {
      const update = vi.mocked(prisma.platformSubscription.updateMany).mock;
      const i = update.calls.findIndex(
        ([args]) => (args as Row).data?.withdrawnAt !== undefined,
      );
      return update.invocationCallOrder[i];
    };
    const unavailable = {
      errorCode: 'PAYMENT_PROVIDER_UNAVAILABLE',
      status: 503,
    };
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(today);
      row = plan();
      // The row as the database holds it: the conditional writes change it
      // only when their condition still holds.
      prisma.platformSubscription.findFirst = vi.fn(async () => ({
        ...row,
      })) as any;
      (prisma.platformSubscription as any).findUnique = vi.fn(async () => ({
        ...row,
      }));
      prisma.platformSubscription.findMany = vi.fn().mockResolvedValue([]);
      prisma.platformSubscription.updateMany = vi.fn(async (args: any) => {
        const where = args.where ?? {};
        if (where.id && where.id !== row.id) return { count: 0 };
        if ('withdrawnAt' in where && where.withdrawnAt === null) {
          if (row.withdrawnAt) return { count: 0 };
        }
        if ('withdrawalFinishedAt' in where && row.withdrawalFinishedAt) {
          return { count: 0 };
        }
        if (where.withdrawnAt?.not === null && !row.withdrawnAt) {
          return { count: 0 };
        }
        if (where.endedInPlanAt?.not === null && !row.endedInPlanAt) {
          return { count: 0 };
        }
        Object.assign(row, args.data);
        return { count: 1 };
      }) as any;
      prisma.user.findUnique = vi
        .fn()
        .mockResolvedValue({ email: 'ana@example.com' });
      // What the payer's email names: the plan and the Profile.
      prisma.platformPlan.findUnique = vi.fn(async () => row.plan) as any;
      (prisma.profile as any).findUnique = vi.fn(async () => row.profile);
      stripeService.getSubscription = vi.fn().mockResolvedValue(running);
      stripeService.latestPaidInvoice = vi.fn().mockResolvedValue(invoice());
      stripeService.refundSubscriptionPayment = vi
        .fn()
        .mockImplementation(async ({ amountInCents }) =>
          refunded({ amount: amountInCents }),
        );
      stripeService.endSubscriptionNow = vi.fn().mockResolvedValue(ended);
      stripeService.voidOpenInvoices = vi.fn().mockResolvedValue(0);
      emailService.sendPlanWithdrawnEmail = vi
        .fn()
        .mockResolvedValue(undefined);
      sentry.captureException.mockClear();
      sentry.captureMessage.mockClear();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('ends the plan, voids its open invoices and refunds the unused part at the provider first, then marks the row and emails the payer, in one request', async () => {
      await withdrawals.withdrawPlan('u_1', 'prof_1');

      expect(stripeService.endSubscriptionNow).toHaveBeenCalledWith(
        'stripe_sub_1',
      );
      expect(stripeService.voidOpenInvoices).toHaveBeenCalledWith(
        'stripe_sub_1',
      );
      // 999 x 20/30 = 666 cents.
      expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledWith({
        paymentIntentId: 'pi_1',
        amountInCents: 666,
        idempotencyKey: 'plan-withdrawal-stripe_sub_1',
        metadata: { reason: 'withdrawal', platformSubscriptionId: 'sub_1' },
      });
      expect(order(stripeService.endSubscriptionNow)).toBeLessThan(
        order(stripeService.voidOpenInvoices),
      );
      expect(order(stripeService.voidOpenInvoices)).toBeLessThan(
        order(stripeService.refundSubscriptionPayment),
      );
      // Marked once, conditionally, only once the provider has settled it:
      // what was refunded, nothing owed by the team, finished.
      expect(order(stripeService.refundSubscriptionPayment)).toBeLessThan(
        markOrder(),
      );
      expect(markCall()?.[0]).toEqual({
        where: { id: 'sub_1', withdrawnAt: null, endedInPlanSettledAt: null },
        data: {
          withdrawnAt: today,
          withdrawalRefundCents: 666,
          withdrawalRefundId: 're_1',
          withdrawalOwedByStaffCents: 0,
          withdrawalFinishedAt: today,
          providerStartedAt: boughtAt,
          status: SubscriptionStatus.CANCELLED,
        },
      });
      expect(usersService.syncUserTier).toHaveBeenCalledWith('u_1');
      expect(markOrder()).toBeLessThan(order(usersService.syncUserTier));
      expect(emailService.sendPlanWithdrawnEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'Pro',
        'ana',
        666,
        'eur',
        0,
      );
      expect(sentry.captureException).not.toHaveBeenCalled();
      expect(sentry.captureMessage).not.toHaveBeenCalled();
    });

    it('withdraws from the add-on, not the plan, when asked for the add-on', async () => {
      await withdrawals.withdrawPlan('u_1', 'prof_1', true);

      expect(
        vi.mocked(prisma.platformSubscription.findFirst).mock.calls[0][0]
          ?.where,
      ).toMatchObject({ profileId: 'prof_1', addOn: true });
      expect(stripeService.endSubscriptionNow).toHaveBeenCalled();
    });

    it('withdraws from an add-on bought by the year, refunding the unused share of the year', async () => {
      // Edits Studio Pro at €79.90 a year, bought on 1 November, 10 days of
      // its 365 used.
      const yearEnd = new Date(boughtAt.getTime() + 365 * DAY);
      row = plan({
        addOn: true,
        billingInterval: 'year',
        periodPriceCents: 7990,
        currentPeriodEnd: yearEnd,
        plan: {
          id: 'plan_studio',
          name: 'Edits Studio Pro',
          priceCents: 799,
          yearlyPriceCents: 7990,
          currency: 'eur',
          features: ['studio_pro'],
        },
      });
      stripeService.latestPaidInvoice.mockResolvedValue(
        invoice({
          totalCents: 7990,
          amountPaidCents: 7990,
          paidCents: 7990,
          periodEnd: yearEnd,
        }),
      );

      await withdrawals.withdrawPlan('u_1', 'prof_1', true);

      // 7990 x 355/365 = 7771.09..., rounded down.
      expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledWith({
        paymentIntentId: 'pi_1',
        amountInCents: 7771,
        idempotencyKey: 'plan-withdrawal-stripe_sub_1',
        metadata: { reason: 'withdrawal', platformSubscriptionId: 'sub_1' },
      });
      expect(markCall()?.[0].data).toMatchObject({
        withdrawalRefundCents: 7771,
        withdrawalOwedByStaffCents: 0,
        status: SubscriptionStatus.CANCELLED,
      });
    });

    it('acts on the running plan only, never on an older withdrawal not finished yet', async () => {
      await withdrawals.withdrawPlan('u_1', 'prof_1');

      expect(
        vi.mocked(prisma.platformSubscription.findFirst).mock.calls[0][0]
          ?.where,
      ).toEqual({
        userId: 'u_1',
        profileId: 'prof_1',
        addOn: false,
        withdrawnAt: null,
        status: {
          in: [
            SubscriptionStatus.ACTIVE,
            SubscriptionStatus.TRIALING,
            SubscriptionStatus.PAST_DUE,
          ],
        },
      });
    });

    it('works out the unused part in whole cents, rounded down', () => {
      const start = boughtAt.getTime();
      const end = periodEnd.getTime();
      expect(unusedPartCents(999, start, end, start + 10 * DAY)).toBe(666);
      expect(unusedPartCents(999, start, end, start)).toBe(999);
      expect(unusedPartCents(1000, start, end, start + 1)).toBe(999);
      expect(unusedPartCents(999, start, end, end + DAY)).toBe(0);
      expect(unusedPartCents(0, start, end, start)).toBe(0);
      expect(unusedPartCents(999, end, end, start)).toBe(0);
      // A year of a large amount stays exact.
      expect(
        unusedPartCents(1_000_000_00, start, start + 365 * DAY, start + DAY),
      ).toBe(Math.floor((1_000_000_00 * 364) / 365));
    });

    it('works out the refund on the period of the row when the invoice names none', async () => {
      stripeService.latestPaidInvoice.mockResolvedValue(
        invoice({ periodStart: today, periodEnd: today }),
      );

      await withdrawals.withdrawPlan('u_1', 'prof_1');

      expect(markCall()?.[0].data.withdrawalRefundCents).toBe(666);
    });

    it('a free invoice owes nothing: no refund, and the plan still ends', async () => {
      stripeService.latestPaidInvoice.mockResolvedValue(
        invoice({
          totalCents: 0,
          amountPaidCents: 0,
          paidCents: 0,
          paymentIntentId: null,
        }),
      );

      await withdrawals.withdrawPlan('u_1', 'prof_1');

      expect(markCall()?.[0].data).toMatchObject({ withdrawalRefundCents: 0 });
      expect(stripeService.refundSubscriptionPayment).not.toHaveBeenCalled();
      expect(stripeService.endSubscriptionNow).toHaveBeenCalled();
      expect(emailService.sendPlanWithdrawnEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'Pro',
        'ana',
        0,
        'eur',
        0,
      );
    });

    it('a plan paid wholly from the balance is withdrawn like any other: it ends, nothing goes to the card, the team owes the unused part and is told once', async () => {
      stripeService.latestPaidInvoice.mockResolvedValue(
        invoice({ amountPaidCents: 0, paidCents: 0, paymentIntentId: null }),
      );

      await expect(
        withdrawals.withdrawPlan('u_1', 'prof_1'),
      ).resolves.toBeDefined();

      expect(markCall()?.[0].data).toMatchObject({
        withdrawalRefundCents: 0,
        status: SubscriptionStatus.CANCELLED,
      });
      expect(stripeService.endSubscriptionNow).toHaveBeenCalled();
      expect(stripeService.refundSubscriptionPayment).not.toHaveBeenCalled();
      expect(emailService.sendPlanWithdrawnEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'Pro',
        'ana',
        0,
        'eur',
        666,
      );
      expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
      expect(sentry.captureMessage).toHaveBeenCalledWith(
        'Plan withdrawal of subscription sub_1: 666 cents are owed by staff',
        {
          level: 'warning',
          tags: { area: 'plan-withdrawal' },
          // Its own issue in the tracker, so none is lost among others.
          fingerprint: ['plan-withdrawal-owed', 'sub_1'],
          extra: {
            platformSubscriptionId: 'sub_1',
            stripeSubscriptionId: 'stripe_sub_1',
            paymentIntentId: null,
            refundIds: [],
            refusedPaymentIntentIds: [],
            owedByStaffCents: 666,
          },
        },
      );
      expect(markCall()?.[0].data).toMatchObject({
        withdrawalOwedByStaffCents: 666,
      });
    });

    it('a plan paid 600 by card and 399 from the balance, 10 of 30 days used, refunds 400 to the card and the team owes 266, told once', async () => {
      stripeService.latestPaidInvoice.mockResolvedValue(
        invoice({ amountPaidCents: 600, paidCents: 600 }),
      );
      // Still pending at the bank: the provider finishes it.
      stripeService.refundSubscriptionPayment.mockResolvedValueOnce(
        refunded({ status: 'pending', amount: 400 }),
      );

      await withdrawals.withdrawPlan('u_1', 'prof_1');

      expect(markCall()?.[0].data).toMatchObject({
        withdrawalRefundCents: 400,
      });
      expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledWith(
        expect.objectContaining({
          amountInCents: 400,
          paymentIntentId: 'pi_1',
        }),
      );
      expect(emailService.sendPlanWithdrawnEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'Pro',
        'ana',
        400,
        'eur',
        266,
      );
      expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
      expect(sentry.captureMessage).toHaveBeenCalledWith(
        expect.stringContaining('266 cents'),
        expect.anything(),
      );
    });

    it('a plan paid wholly by card owes the team nothing and tells no one', async () => {
      await withdrawals.withdrawPlan('u_1', 'prof_1');

      expect(sentry.captureMessage).not.toHaveBeenCalled();
    });

    it('counts the 14 days from the purchase at the provider kept on the row, not from when the row was written', async () => {
      // Written on the 1st, but bought 15 days ago.
      row = plan({ providerStartedAt: new Date(today.getTime() - 15 * DAY) });

      await expect(
        withdrawals.withdrawPlan('u_1', 'prof_1'),
      ).rejects.toMatchObject({
        errorCode: 'WITHDRAWAL_PERIOD_ENDED',
        status: 400,
        details: { deadline: '2026-11-10T00:00:00.000Z' },
        message: expect.stringContaining('2026-11-10'),
      });
      // Read once, for a move just paid; the purchase kept is not read.
      expect(stripeService.getSubscription).toHaveBeenCalledTimes(1);
      expect(markCall()).toBeUndefined();
      expect(stripeService.endSubscriptionNow).not.toHaveBeenCalled();

      // The other way round: a row written late, a purchase 13 days ago.
      row = plan({
        createdAt: new Date(today.getTime() - 20 * DAY),
        providerStartedAt: new Date(today.getTime() - 13 * DAY),
      });
      await withdrawals.withdrawPlan('u_1', 'prof_1');
      expect(markCall()).toBeDefined();
    });

    it('reads the purchase from the provider for a row that does not keep it, and keeps it', async () => {
      row = plan({ providerStartedAt: null });
      stripeService.getSubscription.mockResolvedValue({
        ...running,
        start_date: seconds(new Date(today.getTime() - 15 * DAY)),
      });

      await expect(
        withdrawals.withdrawPlan('u_1', 'prof_1'),
      ).rejects.toMatchObject({ errorCode: 'WITHDRAWAL_PERIOD_ENDED' });
      expect(stripeService.getSubscription).toHaveBeenCalledWith(
        'stripe_sub_1',
      );
      // Kept, so it is read once.
      expect(row.providerStartedAt).toEqual(
        new Date(today.getTime() - 15 * DAY),
      );

      row = plan({ providerStartedAt: null });
      stripeService.getSubscription.mockResolvedValue(running);
      await withdrawals.withdrawPlan('u_1', 'prof_1');
      expect(markCall()?.[0].data.providerStartedAt).toEqual(boughtAt);
    });

    it('allows the last moment of the 14 days, and the billing status shows it until then', async () => {
      vi.setSystemTime(new Date(boughtAt.getTime() + 14 * DAY));
      const status = await planStatus.getBillingStatus('u_1', 'prof_1');
      expect(status.subscription?.withdrawableUntil).toEqual(
        new Date(boughtAt.getTime() + 14 * DAY),
      );

      await withdrawals.withdrawPlan('u_1', 'prof_1');
      expect(markCall()).toBeDefined();
    });

    it('one moment after, both the billing status and the server refuse', async () => {
      vi.setSystemTime(new Date(boughtAt.getTime() + 14 * DAY + 1));
      const status = await planStatus.getBillingStatus('u_1', 'prof_1');
      expect(status.subscription?.withdrawableUntil).toBeNull();

      await expect(
        withdrawals.withdrawPlan('u_1', 'prof_1'),
      ).rejects.toMatchObject({ errorCode: 'WITHDRAWAL_PERIOD_ENDED' });
    });

    it('refuses when the Profile in use has no plan the person pays', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(null);

      await expect(withdrawals.withdrawPlan('u_1', '')).rejects.toMatchObject({
        errorCode: 'SUBSCRIPTION_NOT_FOUND',
      });
      expect(prisma.platformSubscription.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ profileId: '__no_profile__' }),
        }),
      );
      expect(stripeService.endSubscriptionNow).not.toHaveBeenCalled();
    });

    it('a subscription the provider no longer holds is answered as gone, with nothing marked', async () => {
      row = plan({ providerStartedAt: null });
      stripeService.getSubscription.mockRejectedValue(
        Object.assign(new Error('No such subscription'), {
          type: 'StripeInvalidRequestError',
        }),
      );

      await expect(
        withdrawals.withdrawPlan('u_1', 'prof_1'),
      ).rejects.toMatchObject({ errorCode: 'SUBSCRIPTION_NOT_FOUND' });
      expect(markCall()).toBeUndefined();
    });

    it('a failure to stop the benefits after marking does not hold back the end and the refund', async () => {
      usersService.syncUserTier.mockRejectedValueOnce(new Error('db'));

      await expect(
        withdrawals.withdrawPlan('u_1', 'prof_1'),
      ).resolves.toBeDefined();

      expect(stripeService.endSubscriptionNow).toHaveBeenCalled();
      expect(stripeService.refundSubscriptionPayment).toHaveBeenCalled();
    });

    it('an end the provider cannot do changes nothing here: it is reported, and the person is told to try again', async () => {
      const refused = Object.assign(new Error('rate limited'), {
        type: 'StripeRateLimitError',
      });
      stripeService.endSubscriptionNow.mockRejectedValue(refused);

      await expect(
        withdrawals.withdrawPlan('u_1', 'prof_1'),
      ).rejects.toMatchObject(unavailable);

      // The plan runs on, and can be withdrawn from again.
      expect(markCall()).toBeUndefined();
      expect(row).toMatchObject({
        status: SubscriptionStatus.ACTIVE,
        withdrawnAt: null,
      });
      expect(stripeService.refundSubscriptionPayment).not.toHaveBeenCalled();
      expect(emailService.sendPlanWithdrawnEmail).not.toHaveBeenCalled();
      expect(sentry.captureException).toHaveBeenCalledWith(refused, {
        tags: { area: 'plan-withdrawal' },
        fingerprint: ['plan-withdrawal-unsettled', 'sub_1'],
        extra: {
          platformSubscriptionId: 'sub_1',
          stripeSubscriptionId: 'stripe_sub_1',
          paymentIntentId: 'pi_1',
          refundCents: 666,
        },
      });
    });

    it('a refund that fails marks nothing; trying again finishes it, refunding once', async () => {
      stripeService.refundSubscriptionPayment.mockRejectedValueOnce(
        Object.assign(new Error('socket hang up'), {
          type: 'StripeConnectionError',
        }),
      );

      await expect(
        withdrawals.withdrawPlan('u_1', 'prof_1'),
      ).rejects.toMatchObject(unavailable);
      expect(markCall()).toBeUndefined();
      expect(emailService.sendPlanWithdrawnEmail).not.toHaveBeenCalled();

      // Again: the plan already ended counts as ended, and the refund is
      // asked with the same key and metadata, which find any made before.
      stripeService.endSubscriptionNow.mockRejectedValueOnce(
        Object.assign(new Error('already canceled'), {
          type: 'StripeInvalidRequestError',
        }),
      );
      stripeService.getSubscription.mockResolvedValue(ended);
      await withdrawals.withdrawPlan('u_1', 'prof_1');

      expect(stripeService.refundSubscriptionPayment).toHaveBeenLastCalledWith(
        expect.objectContaining({
          idempotencyKey: 'plan-withdrawal-stripe_sub_1',
          metadata: { reason: 'withdrawal', platformSubscriptionId: 'sub_1' },
        }),
      );
      expect(row.status).toBe(SubscriptionStatus.CANCELLED);
      expect(emailService.sendPlanWithdrawnEmail).toHaveBeenCalledTimes(1);
    });

    it('a refund pending at the bank is left to the provider: the payer is told at once', async () => {
      stripeService.refundSubscriptionPayment.mockResolvedValue(
        refunded({ status: 'pending' }),
      );

      await withdrawals.withdrawPlan('u_1', 'prof_1');

      expect(emailService.sendPlanWithdrawnEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'Pro',
        'ana',
        666,
        'eur',
        0,
      );
      expect(sentry.captureException).not.toHaveBeenCalled();
    });

    it('two requests at once mark the row once and tell the payer once', async () => {
      await Promise.all([
        withdrawals.withdrawPlan('u_1', 'prof_1'),
        withdrawals.withdrawPlan('u_1', 'prof_1'),
      ]);

      const update = vi.mocked(prisma.platformSubscription.updateMany).mock;
      const marks = await Promise.all(
        update.calls
          .map(([args], i) => [args as Row, update.results[i].value] as const)
          .filter(([args]) => args.data?.withdrawnAt !== undefined)
          .map(([, result]) => result),
      );
      expect(marks).toEqual([{ count: 1 }, { count: 0 }]);
      // Both settle at the provider with the same key: one refund.
      const keys = vi
        .mocked(stripeService.refundSubscriptionPayment)
        .mock.calls.map(
          (call: unknown[]) =>
            (call[0] as { idempotencyKey: string }).idempotencyKey,
        );
      expect(new Set(keys)).toEqual(new Set(['plan-withdrawal-stripe_sub_1']));
      expect(emailService.sendPlanWithdrawnEmail).toHaveBeenCalledTimes(1);
    });

    it('reports what the payment could not give back as owed by staff, and tells the payer', async () => {
      // Another refund already stands on the payment: only 600 of the 666
      // owed is left to refund.
      stripeService.refundSubscriptionPayment = vi
        .fn()
        .mockResolvedValue(refunded({ amount: 600 }));

      await withdrawals.withdrawPlan('u_1', 'prof_1');

      expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
      expect(sentry.captureMessage).toHaveBeenCalledWith(
        'Plan withdrawal of subscription sub_1: 66 cents are owed by staff',
        expect.objectContaining({ level: 'warning' }),
      );
      expect(emailService.sendPlanWithdrawnEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'Pro',
        'ana',
        600,
        'eur',
        66,
      );
    });

    it('counts what was already refunded for the subscription for another reason: nothing more, nothing owed by staff', async () => {
      // The add-on was refunded its unused part when a plan that includes
      // it was paid: nothing is left to refund for the withdrawal.
      stripeService.refundSubscriptionPayment = vi
        .fn()
        .mockResolvedValue({ refund: null, refundedCents: 700 });

      await withdrawals.withdrawPlan('u_1', 'prof_1');

      expect(sentry.captureMessage).not.toHaveBeenCalled();
      expect(markCall()?.[0].data).toMatchObject({
        withdrawalRefundCents: 700,
        withdrawalRefundId: null,
        withdrawalOwedByStaffCents: 0,
      });
      expect(emailService.sendPlanWithdrawnEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'Pro',
        'ana',
        700,
        'eur',
        0,
      );
    });

    it('owes all of it by staff when nothing was left of the payment to refund', async () => {
      stripeService.refundSubscriptionPayment = vi
        .fn()
        .mockResolvedValue({ refund: null, refundedCents: 0 });

      await withdrawals.withdrawPlan('u_1', 'prof_1');

      expect(sentry.captureMessage).toHaveBeenCalledWith(
        'Plan withdrawal of subscription sub_1: 666 cents are owed by staff',
        expect.anything(),
      );
      expect(emailService.sendPlanWithdrawnEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'Pro',
        'ana',
        0,
        'eur',
        666,
      );
    });

    describe('after a move to the yearly price', () => {
      const movedAt = new Date('2026-11-10T00:00:00.000Z');
      const yearEnd = new Date('2027-11-10T00:00:00.000Z');
      const yearly = (over: Row = {}) => ({
        id: 'stripe_sub_1',
        status: 'active',
        cancel_at_period_end: false,
        start_date: seconds(new Date('2026-01-01T00:00:00.000Z')),
        metadata: { moved_to_yearly: 'true' },
        items: {
          data: [
            {
              id: 'si_1',
              current_period_start: seconds(movedAt),
              current_period_end: seconds(yearEnd),
              price: { unit_amount: 9990, recurring: { interval: 'year' } },
            },
          ],
        },
        ...over,
      });

      beforeEach(() => {
        // Bought in January, moved to yearly yesterday.
        row = plan({
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          providerStartedAt: new Date('2026-01-01T00:00:00.000Z'),
          billingInterval: 'year',
          contractStartedAt: movedAt,
          currentPeriodStart: movedAt,
          currentPeriodEnd: yearEnd,
        });
        // The move's invoice: the year, less the rest of the month credited.
        stripeService.latestPaidInvoice = vi.fn().mockResolvedValue(
          invoice({
            id: 'in_move',
            totalCents: 8991,
            amountPaidCents: 8991,
            paidCents: 8991,
            creditCents: 999,
            periodStart: movedAt,
            periodEnd: yearEnd,
            paymentIntentId: 'pi_move',
          }),
        );
      });

      it('refunds the unused part of the whole year: of the payment as far as it goes, and the credit beyond it by staff when the month was not paid by card', async () => {
        await withdrawals.withdrawPlan('u_1', 'prof_1');

        // One day of 365 used: 8991 x 364/365 = 8966 of the payment, and
        // 999 x 364/365 = 996 of the credit, 25 of it to the card (all the
        // payment can still give) and 971 by staff.
        expect(markCall()?.[0]).toMatchObject({
          data: expect.objectContaining({ withdrawalRefundCents: 8991 }),
        });
        expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledWith(
          expect.objectContaining({
            paymentIntentId: 'pi_move',
            amountInCents: 8991,
          }),
        );
        expect(sentry.captureMessage).toHaveBeenCalledWith(
          'Plan withdrawal of subscription sub_1: 971 cents are owed by staff',
          expect.anything(),
        );
      });

      it('reads the provider before refusing a row still monthly, and lets the year just paid be withdrawn from', async () => {
        row = plan({
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          providerStartedAt: new Date('2026-01-01T00:00:00.000Z'),
          billingInterval: 'month',
          contractStartedAt: null,
        });
        stripeService.getSubscription = vi.fn().mockResolvedValue(yearly());

        await withdrawals.withdrawPlan('u_1', 'prof_1');

        expect(row.contractStartedAt).toEqual(movedAt);
        expect(markCall()).toBeDefined();
      });

      it('gives no new 14 days to a plan bought yearly, which the move never marked', async () => {
        row = plan({
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          providerStartedAt: new Date('2026-01-01T00:00:00.000Z'),
          billingInterval: 'month',
          contractStartedAt: null,
        });
        stripeService.getSubscription = vi
          .fn()
          .mockResolvedValue(yearly({ metadata: {} }));

        await expect(
          withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject({ errorCode: 'WITHDRAWAL_PERIOD_ENDED' });
        expect(row.contractStartedAt).toBeNull();
        expect(markCall()).toBeUndefined();
      });

      it('refuses as before when the provider cannot be read', async () => {
        row = plan({
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          providerStartedAt: new Date('2026-01-01T00:00:00.000Z'),
          billingInterval: 'month',
          contractStartedAt: null,
        });
        stripeService.getSubscription = vi
          .fn()
          .mockRejectedValue(new Error('socket hang up'));

        await expect(
          withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject({ errorCode: 'WITHDRAWAL_PERIOD_ENDED' });
      });
    });

    describe('when the provider refuses to end the plan', () => {
      beforeEach(() => {
        stripeService.endSubscriptionNow.mockRejectedValue(
          Object.assign(new Error('refused'), {
            type: 'StripeInvalidRequestError',
          }),
        );
      });

      it.each(['canceled', 'incomplete_expired'])(
        'counts it ended when the provider holds it %s, and refunds',
        async (status) => {
          stripeService.getSubscription.mockResolvedValue({ ...ended, status });

          await withdrawals.withdrawPlan('u_1', 'prof_1');

          expect(stripeService.refundSubscriptionPayment).toHaveBeenCalled();
          expect(sentry.captureException).not.toHaveBeenCalled();
        },
      );

      it('marks nothing and refunds nothing when the provider still holds it running', async () => {
        stripeService.getSubscription.mockResolvedValue(running);

        await expect(
          withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject(unavailable);

        expect(row.status).toBe(SubscriptionStatus.ACTIVE);
        expect(sentry.captureException).toHaveBeenCalled();
        expect(stripeService.voidOpenInvoices).not.toHaveBeenCalled();
        expect(stripeService.refundSubscriptionPayment).not.toHaveBeenCalled();
        expect(emailService.sendPlanWithdrawnEmail).not.toHaveBeenCalled();
      });

      it('marks nothing when the subscription cannot be read back', async () => {
        stripeService.getSubscription.mockRejectedValue(new Error('down'));

        await expect(
          withdrawals.withdrawPlan('u_1', 'prof_1'),
        ).rejects.toMatchObject(unavailable);

        expect(sentry.captureException).toHaveBeenCalled();
        expect(stripeService.refundSubscriptionPayment).not.toHaveBeenCalled();
      });
    });

    it('a failed email does not fail the withdrawal', async () => {
      emailService.sendPlanWithdrawnEmail.mockRejectedValueOnce(
        new Error('mail down'),
      );

      await expect(
        withdrawals.withdrawPlan('u_1', 'prof_1'),
      ).resolves.toBeDefined();
      expect(stripeService.refundSubscriptionPayment).toHaveBeenCalled();
    });
  });

  describe('resumePlan', () => {
    const future = new Date(Date.now() + 10 * 24 * 3600 * 1000);
    const plan = (over: Record<string, unknown> = {}) => ({
      id: 'sub_1',
      planId: 'plan_pro',
      stripeSubscriptionId: 'stripe_sub_1',
      status: SubscriptionStatus.ACTIVE,
      createdAt: new Date('2026-10-01T00:00:00.000Z'),
      currentPeriodStart: new Date('2026-10-01T00:00:00.000Z'),
      currentPeriodEnd: future,
      cancelAtPeriodEnd: true,
      plan: {
        id: 'plan_pro',
        name: 'Pro',
        priceCents: 2000,
        currency: 'EUR',
        features: [],
      },
      profile: { username: 'ana' },
      ...over,
    });

    beforeEach(() => {
      prisma.platformSubscription.updateMany = vi
        .fn()
        .mockResolvedValue({ count: 1 });
    });

    it('does not resume a plan for someone who is not 18 or older', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(plan());
      payerAge.assertPayerOfAge.mockRejectedValueOnce(
        Object.assign(new Error('under age'), { errorCode: 'PAYER_UNDER_AGE' }),
      );
      await expect(service.resumePlan('u_1', 'prof_1')).rejects.toMatchObject({
        errorCode: 'PAYER_UNDER_AGE',
      });
      expect(stripeService.resumeSubscription).not.toHaveBeenCalled();
      expect(prisma.platformSubscription.updateMany).not.toHaveBeenCalled();
    });

    it('takes back the cancellation, unmarks it, and emails the payer', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(plan());
      prisma.user.findUnique = vi
        .fn()
        .mockResolvedValue({ email: 'ana@example.com' });
      emailService.sendPlanResumedEmail = vi.fn().mockResolvedValue(undefined);

      await service.resumePlan('u_1', 'prof_1');

      // Only the person who pays, for the Profile in use, and only a plan
      // still in force: not one whose renewal failed.
      expect(prisma.platformSubscription.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            userId: 'u_1',
            profileId: 'prof_1',
            status: {
              in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.TRIALING],
            },
          }),
        }),
      );
      expect(stripeService.resumeSubscription).toHaveBeenCalledWith(
        'stripe_sub_1',
      );
      // Changed only while still cancelled.
      expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith({
        where: { id: 'sub_1', cancelAtPeriodEnd: true },
        data: { cancelAtPeriodEnd: false },
      });
      expect(emailService.sendPlanResumedEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'Pro',
        'ana',
        future,
        // No other plan comes that day.
        undefined,
      );
    });

    it('does not resume the add-on beside a plan that already includes it', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(plan());
      prisma.platformSubscription.count = vi.fn().mockResolvedValue(1);

      await expect(service.resumePlan('u_1', 'prof_1', true)).rejects.toThrow(
        'This profile already has Edits Studio Pro with its plan.',
      );
      expect(stripeService.resumeSubscription).not.toHaveBeenCalled();
      expect(
        vi.mocked(prisma.platformSubscription.count).mock.calls[0][0]?.where,
      ).toMatchObject({ profileId: 'prof_1', addOn: false });
    });

    it('resumes the add-on, not the plan, when asked for the add-on', async () => {
      prisma.platformSubscription.findFirst = vi
        .fn()
        .mockResolvedValue(plan({ cancelAtPeriodEnd: false }));

      await service.resumePlan('u_1', 'prof_1', true);

      expect(
        vi.mocked(prisma.platformSubscription.findFirst).mock.calls[0][0]
          ?.where,
      ).toMatchObject({ profileId: 'prof_1', addOn: true });
    });

    it('a plan that is not cancelled is left as it is', async () => {
      prisma.platformSubscription.findFirst = vi
        .fn()
        .mockResolvedValue(plan({ cancelAtPeriodEnd: false }));
      emailService.sendPlanResumedEmail = vi.fn();

      const res = await service.resumePlan('u_1', 'prof_1');

      expect(stripeService.resumeSubscription).not.toHaveBeenCalled();
      expect(prisma.platformSubscription.updateMany).not.toHaveBeenCalled();
      expect(emailService.sendPlanResumedEmail).not.toHaveBeenCalled();
      expect(res).toBeDefined();
    });

    it('a plan whose period has ended is not resumed', async () => {
      prisma.platformSubscription.findFirst = vi
        .fn()
        .mockResolvedValue(
          plan({ currentPeriodEnd: new Date(Date.now() - 1000) }),
        );

      await expect(service.resumePlan('u_1', 'prof_1')).rejects.toMatchObject({
        errorCode: 'SUBSCRIPTION_NOT_FOUND',
      });
      expect(stripeService.resumeSubscription).not.toHaveBeenCalled();
    });

    it('refuses without a plan the person pays for the Profile in use', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(null);

      await expect(service.resumePlan('u_1', '')).rejects.toMatchObject({
        errorCode: 'SUBSCRIPTION_NOT_FOUND',
      });
      expect(prisma.platformSubscription.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ profileId: '__no_profile__' }),
        }),
      );
    });

    it('nothing is unmarked when the payment provider refuses', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(plan());
      vi.mocked(stripeService.resumeSubscription).mockRejectedValueOnce(
        new Error('stripe down'),
      );

      await expect(service.resumePlan('u_1', 'prof_1')).rejects.toThrow(
        'stripe down',
      );
      expect(prisma.platformSubscription.updateMany).not.toHaveBeenCalled();
    });

    it('a failed lookup of the payer, or a payer with no email, does not undo the resumption', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(plan());
      prisma.user.findUnique = vi
        .fn()
        .mockRejectedValueOnce(new Error('db'))
        .mockResolvedValueOnce({ email: null });
      emailService.sendPlanResumedEmail = vi.fn();

      await expect(service.resumePlan('u_1', 'prof_1')).resolves.toBeDefined();
      prisma.platformSubscription.findFirst = vi
        .fn()
        .mockResolvedValue(plan({ profile: null }));
      await expect(service.resumePlan('u_1', 'prof_1')).resolves.toBeDefined();

      expect(prisma.platformSubscription.updateMany).toHaveBeenCalledTimes(2);
      expect(emailService.sendPlanResumedEmail).not.toHaveBeenCalled();
    });

    it('a payer whose plan has no Profile name is still emailed', async () => {
      prisma.platformSubscription.findFirst = vi
        .fn()
        .mockResolvedValue(plan({ profile: null }));
      prisma.user.findUnique = vi
        .fn()
        .mockResolvedValue({ email: 'ana@example.com' });
      emailService.sendPlanResumedEmail = vi.fn().mockResolvedValue(undefined);

      await service.resumePlan('u_1', 'prof_1');

      expect(emailService.sendPlanResumedEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'Pro',
        '',
        future,
        undefined,
      );
    });

    it('two requests at once email the payer once', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(plan());
      prisma.platformSubscription.updateMany = vi
        .fn()
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 0 });
      prisma.user.findUnique = vi
        .fn()
        .mockResolvedValue({ email: 'ana@example.com' });
      emailService.sendPlanResumedEmail = vi.fn().mockResolvedValue(undefined);

      await Promise.all([
        service.resumePlan('u_1', 'prof_1'),
        service.resumePlan('u_1', 'prof_1'),
      ]);

      expect(emailService.sendPlanResumedEmail).toHaveBeenCalledTimes(1);
    });

    it('a plan the provider already ended is synced and answered as gone', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(plan());
      emailService.sendPlanResumedEmail = vi.fn();
      const refused = Object.assign(new Error('No such subscription'), {
        type: 'StripeInvalidRequestError',
      });
      vi.mocked(stripeService.resumeSubscription).mockRejectedValueOnce(
        refused,
      );
      stripeService.getSubscription.mockResolvedValueOnce({
        id: 'stripe_sub_1',
        status: 'canceled',
        cancel_at_period_end: false,
        items: {
          data: [
            {
              current_period_start: 1_796_061_164,
              current_period_end: 1_798_653_164,
            },
          ],
        },
      });

      await expect(service.resumePlan('u_1', 'prof_1')).rejects.toMatchObject({
        errorCode: 'SUBSCRIPTION_NOT_FOUND',
      });
      expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith({
        where: written('stripe_sub_1'),
        data: expect.objectContaining({ status: SubscriptionStatus.CANCELLED }),
      });
      expect(emailService.sendPlanResumedEmail).not.toHaveBeenCalled();
    });

    it('a provider refusal it cannot read again still answers the plan as gone', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(plan());
      vi.mocked(stripeService.resumeSubscription).mockRejectedValueOnce(
        Object.assign(new Error('gone'), { type: 'StripeInvalidRequestError' }),
      );
      stripeService.getSubscription.mockRejectedValueOnce(new Error('down'));

      await expect(service.resumePlan('u_1', 'prof_1')).rejects.toMatchObject({
        errorCode: 'SUBSCRIPTION_NOT_FOUND',
      });
      expect(prisma.platformSubscription.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('switchPlanToYearly', () => {
    const periodStart = 1_793_000_000;
    const row = (over: Record<string, unknown> = {}) => ({
      id: 'sub_1',
      planId: 'plan_premium',
      stripeSubscriptionId: 'stripe_sub_1',
      status: SubscriptionStatus.ACTIVE,
      addOn: false,
      billingInterval: 'month',
      cancelAtPeriodEnd: false,
      withdrawnAt: null,
      providerStartedAt: new Date('2026-01-01T00:00:00.000Z'),
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      currentPeriodStart: new Date('2026-11-01T00:00:00.000Z'),
      currentPeriodEnd: new Date('2026-12-01T00:00:00.000Z'),
      plan: {
        id: 'plan_premium',
        name: 'Premium',
        priceCents: 999,
        yearlyPriceCents: 9990,
        yearlyStripePriceId: 'price_year',
        currency: 'EUR',
        features: [],
      },
      ...over,
    });
    const atProvider = (
      interval: string,
      over: Record<string, unknown> = {},
    ) => ({
      id: 'stripe_sub_1',
      status: 'active',
      cancel_at_period_end: false,
      items: {
        data: [
          {
            id: 'si_1',
            current_period_start: periodStart,
            current_period_end: periodStart + 30 * 86400,
            price: { id: `price_${interval}`, recurring: { interval } },
          },
        ],
      },
      ...over,
    });

    beforeEach(() => {
      prisma.user.findUnique = vi
        .fn()
        .mockResolvedValue({ isTestAccount: false });
      prisma.platformSubscription.updateMany = vi
        .fn()
        .mockResolvedValue({ count: 1 });
      stripeService.switchSubscriptionPrice = vi.fn();
      // Ten days into a period that was paid.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime((periodStart + 10 * 86400) * 1000);
      stripeService.latestPaidInvoice.mockResolvedValue({
        periodEnd: new Date((periodStart + 30 * 86400) * 1000),
      });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('charges no year to whoever has with them the money of advertising that was shown', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(row());
      takenBack();
      await expect(
        changes.switchPlanToYearly('u_1', 'prof_1'),
      ).rejects.toMatchObject({ errorCode: 'PAYMENT_TAKEN_BACK' });
      expect(stripeService.switchSubscriptionPrice).not.toHaveBeenCalled();
    });

    it('moves the monthly plan to its yearly price now, crediting the rest of the month, and keeps it yearly on the row', async () => {
      // The row before the change, then as the status reads it after.
      prisma.platformSubscription.findFirst = vi
        .fn()
        .mockResolvedValueOnce(row())
        .mockResolvedValue(row({ billingInterval: 'year' }));
      stripeService.getSubscriptionWithInvoice = vi
        .fn()
        .mockResolvedValue(atProvider('month'));
      stripeService.switchSubscriptionPrice.mockResolvedValue(
        atProvider('year', { metadata: { moved_to_yearly: 'true' } }),
      );

      const result = await changes.switchPlanToYearly('u_1', 'prof_1');

      expect(stripeService.switchSubscriptionPrice).toHaveBeenCalledWith({
        subscriptionId: 'stripe_sub_1',
        itemId: 'si_1',
        priceId: 'price_year',
        metadata: expect.objectContaining({
          plan_start_consent: expect.any(String),
        }),
        // A key of this request: the library's retries reuse it.
        idempotencyKey: expect.stringMatching(
          /^plan_yearly_.+_stripe_sub_1_\d+$/,
        ),
      });
      expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: written('stripe_sub_1'),
          data: expect.objectContaining({ billingInterval: 'year' }),
        }),
      );
      // The move is a new contract: its 14 days count from the new period.
      expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith({
        where: {
          stripeSubscriptionId: 'stripe_sub_1',
          billingInterval: 'month',
        },
        data: { contractStartedAt: new Date(periodStart * 1000) },
      });
      expect(result.paymentUrl).toBeNull();
      expect(result.subscription).toMatchObject({
        billingInterval: 'year',
        priceCents: 9990,
        yearlyPriceCents: null,
      });
    });

    it('leaves the plan monthly and gives the page to pay when the charge waits for the payer', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(row());
      stripeService.getSubscriptionWithInvoice = vi
        .fn()
        .mockResolvedValue(atProvider('month'));
      stripeService.switchSubscriptionPrice.mockResolvedValue(
        atProvider('month', {
          pending_update: { subscription_items: [] },
          latest_invoice: {
            status: 'open',
            hosted_invoice_url: 'https://pay.example/inv_1',
          },
        }),
      );

      const result = await changes.switchPlanToYearly('u_1', 'prof_1');

      expect(result.paymentUrl).toBe('https://pay.example/inv_1');
      // Only the claim is written, and let go: the row stays monthly until
      // it is paid.
      expect(
        vi
          .mocked(prisma.platformSubscription.updateMany)
          .mock.calls.map(([write]) => write.data),
      ).toEqual([{ moveClaimedAt: expect.any(Date) }, { moveClaimedAt: null }]);
      expect(prisma.platformSubscription.updateMany).not.toHaveBeenCalledWith(
        expect.objectContaining({ where: written('stripe_sub_1') }),
      );
      expect(result.subscription).toMatchObject({
        billingInterval: 'month',
        priceCents: 999,
        yearlyPriceCents: 9990,
      });
    });

    it('charges nothing again when the provider already holds it yearly, and brings the row in line', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(row());
      stripeService.getSubscriptionWithInvoice = vi
        .fn()
        .mockResolvedValue(atProvider('year'));

      await changes.switchPlanToYearly('u_1', 'prof_1');

      expect(stripeService.switchSubscriptionPrice).not.toHaveBeenCalled();
      expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ billingInterval: 'year' }),
        }),
      );
    });

    it.each([
      ['no plan', null, 'SUBSCRIPTION_NOT_FOUND'],
      [
        'a renewal that failed',
        row({ status: SubscriptionStatus.PAST_DUE }),
        'SUBSCRIPTION_NOT_FOUND',
      ],
      [
        'a plan already yearly',
        row({ billingInterval: 'year' }),
        'ACTIVE_SUBSCRIPTION_EXISTS',
      ],
      [
        'a cancelled plan',
        row({ cancelAtPeriodEnd: true }),
        'ACTIVE_SUBSCRIPTION_EXISTS',
      ],
      [
        'a withdrawn plan',
        row({ withdrawnAt: new Date() }),
        'ACTIVE_SUBSCRIPTION_EXISTS',
      ],
      [
        'a plan with no yearly price',
        row({
          plan: {
            ...row().plan,
            yearlyStripePriceId: null,
            yearlyPriceCents: null,
          },
        }),
        'PRICE_NOT_FOUND',
      ],
    ])('refuses %s and charges nothing', async (_label, found, errorCode) => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(found);
      await expect(
        changes.switchPlanToYearly('u_1', 'prof_1'),
      ).rejects.toMatchObject({ errorCode });
      expect(stripeService.switchSubscriptionPrice).not.toHaveBeenCalled();
    });

    it('answers that the plan has ended when the provider no longer holds it, on reading it or on moving it', async () => {
      const gone = Object.assign(new Error('No such subscription'), {
        type: 'StripeInvalidRequestError',
      });
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(row());
      stripeService.getSubscription = vi.fn().mockRejectedValue(gone);
      stripeService.getSubscriptionWithInvoice = vi
        .fn()
        .mockRejectedValue(gone);
      await expect(
        changes.switchPlanToYearly('u_1', 'prof_1'),
      ).rejects.toMatchObject({ errorCode: 'SUBSCRIPTION_NOT_FOUND' });

      stripeService.getSubscriptionWithInvoice = vi
        .fn()
        .mockResolvedValue(atProvider('month'));
      stripeService.switchSubscriptionPrice.mockRejectedValue(gone);
      await expect(
        changes.switchPlanToYearly('u_1', 'prof_1'),
      ).rejects.toMatchObject({ errorCode: 'SUBSCRIPTION_NOT_FOUND' });
    });

    it('says the yearly price could not be applied, not that the plan ended, when the provider refuses the change of a running plan', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(row());
      stripeService.getSubscriptionWithInvoice = vi
        .fn()
        .mockResolvedValue(atProvider('month'));
      stripeService.getSubscription = vi
        .fn()
        .mockResolvedValue(atProvider('month'));
      stripeService.switchSubscriptionPrice.mockRejectedValue(
        Object.assign(new Error('No such price'), {
          type: 'StripeInvalidRequestError',
        }),
      );
      await expect(
        changes.switchPlanToYearly('u_1', 'prof_1'),
      ).rejects.toMatchObject({ errorCode: 'PRICE_NOT_FOUND' });
    });

    it('refuses a second request while the first holds the move, before asking the provider anything', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(row());
      prisma.platformSubscription.updateMany = vi
        .fn()
        .mockResolvedValue({ count: 0 });
      stripeService.getSubscriptionWithInvoice = vi.fn();
      await expect(
        changes.switchPlanToYearly('u_1', 'prof_1'),
      ).rejects.toMatchObject({ errorCode: 'PLAN_CHANGE_IN_PROGRESS' });
      expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: 'sub_1',
          planId: 'plan_premium',
          billingInterval: 'month',
        }),
        data: { moveClaimedAt: expect.any(Date) },
      });
      expect(stripeService.getSubscriptionWithInvoice).not.toHaveBeenCalled();
      expect(stripeService.switchSubscriptionPrice).not.toHaveBeenCalled();
    });

    it.each([
      ['cancelled at the end of its period', { cancel_at_period_end: true }],
      ['not running', { status: 'past_due' }],
    ])(
      'charges nothing for a plan the provider holds %s, and brings the row in line',
      async (_label, over) => {
        prisma.platformSubscription.findFirst = vi
          .fn()
          .mockResolvedValue(row());
        stripeService.getSubscriptionWithInvoice = vi
          .fn()
          .mockResolvedValue(atProvider('month', over));
        await expect(
          changes.switchPlanToYearly('u_1', 'prof_1'),
        ).rejects.toMatchObject({ errorCode: 'ACTIVE_SUBSCRIPTION_EXISTS' });
        expect(stripeService.switchSubscriptionPrice).not.toHaveBeenCalled();
        expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: written('stripe_sub_1') }),
        );
      },
    );

    it('gives again the page of a move that still waits for its charge, and charges nothing new', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(row());
      stripeService.getSubscriptionWithInvoice = vi.fn().mockResolvedValue(
        atProvider('month', {
          pending_update: {},
          latest_invoice: {
            status: 'open',
            hosted_invoice_url: 'https://pay.example/inv_1',
          },
        }),
      );
      const result = await changes.switchPlanToYearly('u_1', 'prof_1');
      expect(result).toMatchObject({
        pending: true,
        paymentUrl: 'https://pay.example/inv_1',
      });
      expect(stripeService.switchSubscriptionPrice).not.toHaveBeenCalled();
    });

    it('offers no page for a waiting charge whose invoice can no longer be paid', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(row());
      stripeService.getSubscriptionWithInvoice = vi
        .fn()
        .mockResolvedValue(atProvider('month'));
      stripeService.switchSubscriptionPrice.mockResolvedValue(
        atProvider('month', {
          pending_update: {},
          latest_invoice: {
            status: 'void',
            hosted_invoice_url: 'https://pay.example/void',
          },
        }),
      );
      const result = await changes.switchPlanToYearly('u_1', 'prof_1');
      expect(result).toMatchObject({ pending: true, paymentUrl: null });
    });

    it('asks again for a move whose earlier charge expired unpaid, under a new key', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(row());
      stripeService.getSubscriptionWithInvoice = vi.fn().mockResolvedValue(
        atProvider('month', {
          pending_update: null,
          latest_invoice: {
            status: 'void',
            hosted_invoice_url: 'https://pay.example/old',
          },
        }),
      );
      stripeService.switchSubscriptionPrice.mockResolvedValue(
        atProvider('month', {
          pending_update: {},
          latest_invoice: {
            status: 'open',
            hosted_invoice_url: 'https://pay.example/new',
          },
        }),
      );
      const result = await changes.switchPlanToYearly('u_1', 'prof_1');
      expect(result.paymentUrl).toBe('https://pay.example/new');
      expect(stripeService.switchSubscriptionPrice).toHaveBeenCalledWith(
        expect.objectContaining({
          idempotencyKey: expect.stringMatching(
            /^plan_yearly_.+_stripe_sub_1_\d+$/,
          ),
        }),
      );
    });

    it('marks the move at the provider, so only a moved plan starts new 14 days', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(row());
      stripeService.getSubscriptionWithInvoice = vi
        .fn()
        .mockResolvedValue(atProvider('month'));
      stripeService.switchSubscriptionPrice.mockResolvedValue(
        atProvider('month', { pending_update: {}, latest_invoice: null }),
      );
      const result = await changes.switchPlanToYearly('u_1', 'prof_1');
      expect(stripeService.switchSubscriptionPrice).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({ moved_to_yearly: 'true' }),
        }),
      );
      // Waiting with no page to pay given: said to be waiting, none offered.
      expect(result).toMatchObject({ pending: true, paymentUrl: null });
    });

    it('charges nothing for a subscription with no item at the provider', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(row());
      stripeService.getSubscriptionWithInvoice = vi
        .fn()
        .mockResolvedValue(atProvider('month', { items: { data: [] } }));
      await expect(changes.switchPlanToYearly('u_1', 'prof_1')).rejects.toThrow(
        /no item whose price can change/,
      );
      expect(stripeService.switchSubscriptionPrice).not.toHaveBeenCalled();
    });

    it('refuses someone who is not 18 or older before anything is charged', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(row());
      payerAge.assertPayerOfAge.mockRejectedValueOnce(
        Object.assign(new Error('under age'), { errorCode: 'PAYER_UNDER_AGE' }),
      );
      await expect(
        changes.switchPlanToYearly('u_1', 'prof_1'),
      ).rejects.toMatchObject({ errorCode: 'PAYER_UNDER_AGE' });
      expect(stripeService.switchSubscriptionPrice).not.toHaveBeenCalled();
    });

    it('counts the 14 days to withdraw from the move to the yearly price, not from the first purchase', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-20T00:00:00.000Z'));
      try {
        const movedAt = new Date('2026-11-15T00:00:00.000Z');
        prisma.platformSubscription.findFirst = vi
          .fn()
          .mockResolvedValueOnce(
            row({
              billingInterval: 'year',
              contractStartedAt: movedAt,
              createdAt: new Date('2026-01-01T00:00:00.000Z'),
            }),
          )
          .mockResolvedValue(null);
        const status = await planStatus.getBillingStatus('u_1', 'prof_1');
        expect(status.subscription?.withdrawableUntil).toEqual(
          new Date('2026-11-29T00:00:00.000Z'),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('looks only at the plan of the Profile in use that the person pays, never an add-on', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(null);
      await expect(
        changes.switchPlanToYearly('u_1', 'prof_1'),
      ).rejects.toThrow();
      expect(prisma.platformSubscription.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            userId: 'u_1',
            profileId: 'prof_1',
            addOn: false,
          }),
        }),
      );
    });
  });

  describe('getBillingStatus', () => {
    describe('withdrawableUntil', () => {
      const boughtAt = new Date('2026-11-01T00:00:00.000Z');
      const row = (status: SubscriptionStatus) => ({
        id: 'sub_1',
        planId: 'plan_pro',
        status,
        createdAt: boughtAt,
        currentPeriodStart: boughtAt,
        currentPeriodEnd: new Date('2026-12-01T00:00:00.000Z'),
        cancelAtPeriodEnd: false,
        plan: { name: 'Pro', priceCents: 999, currency: 'eur', features: [] },
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it('is 14 days after the purchase at the provider while they last, for the plan and the add-on, read once and kept for a row that does not keep it', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-10T00:00:00.000Z'));
        prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue({
          ...row(SubscriptionStatus.ACTIVE),
          // Written a day after the purchase.
          createdAt: new Date('2026-11-02T00:00:00.000Z'),
          providerStartedAt: null,
          stripeSubscriptionId: 'stripe_sub_1',
        });
        stripeService.getSubscription.mockResolvedValue({
          start_date: boughtAt.getTime() / 1000,
        });

        const res = await planStatus.getBillingStatus('u_1', 'prof_1');

        const until = new Date('2026-11-15T00:00:00.000Z');
        expect(res.subscription?.withdrawableUntil).toEqual(until);
        expect(res.studioPro.subscription?.withdrawableUntil).toEqual(until);
        expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith({
          where: { id: 'sub_1', providerStartedAt: null },
          data: { providerStartedAt: boughtAt },
        });
      });

      it('is not offered while the purchase cannot be read from the provider', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-10T00:00:00.000Z'));
        prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue({
          ...row(SubscriptionStatus.ACTIVE),
          providerStartedAt: null,
        });
        stripeService.getSubscription.mockRejectedValue(new Error('down'));

        const res = await planStatus.getBillingStatus('u_1', 'prof_1');

        expect(res.subscription?.withdrawableUntil).toBeNull();
      });

      it('does not ask the provider for a row written more than 14 days ago', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-20T00:00:00.000Z'));
        prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue({
          ...row(SubscriptionStatus.ACTIVE),
          providerStartedAt: null,
        });

        const res = await planStatus.getBillingStatus('u_1', 'prof_1');

        expect(res.subscription?.withdrawableUntil).toBeNull();
        expect(stripeService.getSubscription).not.toHaveBeenCalled();
      });

      it('is null once the 14 days have passed', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-15T00:00:00.001Z'));
        prisma.platformSubscription.findFirst = vi
          .fn()
          .mockResolvedValue(row(SubscriptionStatus.ACTIVE));

        const res = await planStatus.getBillingStatus('u_1', 'prof_1');

        expect(res.subscription?.withdrawableUntil).toBeNull();
      });

      it('counts from the purchase at the provider when the row keeps it, not from when the row was written', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-10T00:00:00.000Z'));
        prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue({
          ...row(SubscriptionStatus.ACTIVE),
          createdAt: new Date('2026-11-02T00:00:00.000Z'),
          providerStartedAt: boughtAt,
        });

        const res = await planStatus.getBillingStatus('u_1', 'prof_1');

        expect(res.subscription?.withdrawableUntil).toEqual(
          new Date('2026-11-15T00:00:00.000Z'),
        );
      });

      it('is null for a plan that no longer runs', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-11-10T00:00:00.000Z'));
        prisma.platformSubscription.findFirst = vi
          .fn()
          .mockResolvedValue(row(SubscriptionStatus.CANCELLED));

        const res = await planStatus.getBillingStatus('u_1', 'prof_1');

        expect(res.subscription?.withdrawableUntil).toBeNull();
      });
    });
    it('returns hasActiveSubscription: true for ACTIVE subscription', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue({
        id: 'sub_1',
        planId: 'plan_pro',
        status: SubscriptionStatus.ACTIVE,
        createdAt: new Date('2026-01-01'),
        currentPeriodStart: new Date('2026-01-01'),
        currentPeriodEnd: new Date('2026-02-01'),
        cancelAtPeriodEnd: false,
        plan: {
          id: 'plan_pro',
          name: 'Pro',
          priceCents: 2000,
          currency: 'EUR',
          features: [],
        },
      });

      const res = await planStatus.getBillingStatus('u_1', 'prof_1');
      expect(res.hasActiveSubscription).toBe(true);
      expect(res.subscription?.planName).toBe('Pro');
      expect(res.subscription?.priceCents).toBe(2000);
    });

    it.each([
      // The provider is trying the card again: the plan still runs.
      [SubscriptionStatus.PAST_DUE, true],
      // It has stopped trying: the plan gives nothing until paid.
      [SubscriptionStatus.UNPAID, false],
    ])('says a plan %s runs: %s', async (status, running) => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue({
        id: 'sub_past',
        planId: 'plan_pro',
        status,
        createdAt: new Date('2026-01-01'),
        plan: {
          name: 'Pro',
          priceCents: 2000,
          currency: 'EUR',
          features: [],
        },
      });

      const res = await planStatus.getBillingStatus('u_1', 'prof_1');
      expect(res.hasActiveSubscription).toBe(running);
      expect(res.subscription?.status).toBe(status);
      // A plan left unpaid is still read, so the person sees it and pays
      // or cancels it.
      expect(prisma.platformSubscription.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: {
              in: [
                SubscriptionStatus.ACTIVE,
                SubscriptionStatus.TRIALING,
                SubscriptionStatus.PAST_DUE,
                SubscriptionStatus.UNPAID,
              ],
            },
          }),
        }),
      );
    });

    it('reads the plan of the Profile in use, and names the other Profiles of the person that have one', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(null);
      prisma.platformSubscription.findMany = vi.fn().mockResolvedValue([
        {
          status: SubscriptionStatus.ACTIVE,
          plan: { name: 'Business' },
          profile: { id: 'prof_shop', username: 'ana.shop' },
        },
        // Kept after its Profile was removed: not listed.
        {
          status: SubscriptionStatus.ACTIVE,
          plan: { name: 'Premium' },
          profile: null,
        },
      ]);

      const res = await planStatus.getBillingStatus('u_1', 'prof_1');

      expect(
        vi.mocked(prisma.platformSubscription.findFirst).mock.calls[0][0]
          ?.where,
      ).toMatchObject({ userId: 'u_1', profileId: 'prof_1' });
      expect(
        vi.mocked(prisma.platformSubscription.findMany).mock.calls[0][0]?.where,
      ).toMatchObject({ userId: 'u_1', profileId: { not: 'prof_1' } });
      expect(res.hasActiveSubscription).toBe(false);
      expect(res.otherProfiles).toEqual([
        {
          profileId: 'prof_shop',
          username: 'ana.shop',
          planName: 'Business',
          status: SubscriptionStatus.ACTIVE,
        },
      ]);
    });

    it('gives a session without a Profile no plan, never the one of another Profile', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(null);

      await planStatus.getBillingStatus('u_1', '');

      expect(
        vi.mocked(prisma.platformSubscription.findFirst).mock.calls[0][0]
          ?.where,
      ).toMatchObject({ profileId: '__no_profile__' });
    });

    it('gives the plan and the Edits Studio Pro add-on apart, and says when the plan already includes it', async () => {
      const row = (name: string, features: string[]) => ({
        id: `sub_${name}`,
        planId: `plan_${name}`,
        status: SubscriptionStatus.ACTIVE,
        createdAt: new Date('2026-01-01'),
        currentPeriodStart: new Date('2026-01-01'),
        currentPeriodEnd: new Date('2026-02-01'),
        cancelAtPeriodEnd: false,
        plan: {
          id: `plan_${name}`,
          name,
          priceCents: 799,
          currency: 'EUR',
          features,
        },
      });
      prisma.platformSubscription.findFirst = vi
        .fn()
        .mockImplementation(({ where }) =>
          Promise.resolve(
            where.addOn
              ? row('Edits Studio Pro', ['studio_pro'])
              : row('Premium', ['verified_badge']),
          ),
        );

      const res = await planStatus.getBillingStatus('u_1', 'prof_1');

      expect(res.subscription?.planName).toBe('Premium');
      expect(res.studioPro).toEqual({
        includedInPlan: false,
        subscription: expect.objectContaining({ planName: 'Edits Studio Pro' }),
      });

      prisma.platformSubscription.findFirst = vi
        .fn()
        .mockImplementation(({ where }) =>
          Promise.resolve(
            where.addOn ? null : row('Business', ['team_access', 'studio_pro']),
          ),
        );
      const business = await planStatus.getBillingStatus('u_1', 'prof_1');
      expect(business.studioPro).toEqual({
        includedInPlan: true,
        subscription: null,
      });
    });

    it('returns null subscription when no subscription found', async () => {
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(null);

      const res = await planStatus.getBillingStatus('u_1', 'prof_1');
      expect(res.hasActiveSubscription).toBe(false);
      expect(res.subscription).toBeNull();
    });
  });

  describe('getPortalUrl', () => {
    it('throws USER_NOT_FOUND when user does not exist', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue(null);
      await expect(service.getPortalUrl('u_none')).rejects.toThrow(
        'User not found',
      );
    });

    it('creates and returns billing portal session', async () => {
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'u_portal',
        email: 'p@test.com',
        stripeCustomerId: 'cust_portal',
      });
      stripeService.createPortalSession.mockResolvedValue({
        url: 'https://billing.stripe.test',
      });

      const res = await service.getPortalUrl('u_portal');
      expect(res).toEqual({ url: 'https://billing.stripe.test' });
      expect(stripeService.createPortalSession).toHaveBeenCalledWith(
        'cust_portal',
        'http://localhost:5173/accounts/billing',
      );
    });
  });

  describe('constructEvent', () => {
    it('delegates to stripeService.constructEvent', () => {
      const buf = Buffer.from('payload');
      stripeService.constructEvent = vi.fn().mockReturnValue({ id: 'evt_1' });

      const res = notices.constructEvent(buf, 'sig_1');
      expect(res).toEqual({ id: 'evt_1' });
      expect(stripeService.constructEvent).toHaveBeenCalledWith(buf, 'sig_1');
    });
  });

  describe('refreshOverdueSubscriptions', () => {
    const atProvider = (id: string, status: string) => ({
      id,
      status,
      cancel_at_period_end: false,
      items: {
        data: [{ current_period_start: 1000, current_period_end: 2000 }],
      },
    });

    it('reads again from the provider the overdue rows with no news for a day, and takes the state it holds now', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-24T12:00:00.000Z'));
      prisma.platformSubscription.findMany = vi
        .fn()
        .mockResolvedValue([
          { stripeSubscriptionId: 'sub_unpaid' },
          { stripeSubscriptionId: 'sub_gone' },
          { stripeSubscriptionId: 'sub_down' },
        ]);
      stripeService.getSubscription.mockImplementation(async (id: string) => {
        if (id === 'sub_gone') {
          throw Object.assign(new Error('No such subscription'), {
            type: 'StripeInvalidRequestError',
          });
        }
        if (id === 'sub_down') throw new Error('socket hang up');
        return atProvider(id, 'unpaid');
      });

      try {
        await expect(sync.refreshOverdueSubscriptions(10)).resolves.toBe(1);
      } finally {
        vi.useRealTimers();
      }

      expect(prisma.platformSubscription.findMany).toHaveBeenCalledWith({
        where: {
          status: SubscriptionStatus.PAST_DUE,
          updatedAt: { lte: new Date('2026-11-23T12:00:00.000Z') },
        },
        select: { stripeSubscriptionId: true },
        orderBy: { updatedAt: 'asc' },
        take: 10,
      });
      // The provider stopped trying: the row gives nothing from now on.
      expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            stripeSubscriptionId: 'sub_unpaid',
          }),
          data: expect.objectContaining({
            status: SubscriptionStatus.UNPAID,
          }),
        }),
      );
      // One the provider does not hold, or cannot answer about, is left.
      expect(prisma.platformSubscription.updateMany).not.toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ stripeSubscriptionId: 'sub_gone' }),
        }),
      );
    });
  });

  describe('a notice of the provider, recorded once', () => {
    const notice = { id: 'evt_n', type: 'unknown.event.type', data: {} };

    it('records a new notice with its payload, handles it, and marks it PROCESSED', async () => {
      prisma.webhookEvent.findUnique = vi.fn().mockResolvedValue(null);
      prisma.webhookEvent.upsert = vi.fn().mockResolvedValue({});
      prisma.webhookEvent.update = vi.fn().mockResolvedValue({});

      await notices.processWebhookEvent(asEvent(notice));

      expect(prisma.webhookEvent.upsert).toHaveBeenCalledWith({
        where: { externalId: 'evt_n' },
        update: {},
        create: {
          provider: 'stripe',
          externalId: 'evt_n',
          payload: notice,
          status: 'PENDING',
        },
      });
      expect(prisma.webhookEvent.update).toHaveBeenCalledWith({
        where: { externalId: 'evt_n' },
        data: { status: 'PROCESSED', processedAt: expect.any(Date) },
      });
    });

    it.each(['PENDING', 'FAILED'])(
      'handles again a notice sent again that was left %s (a crash, or a failure)',
      async (status) => {
        prisma.webhookEvent.findUnique = vi.fn().mockResolvedValue({ status });
        prisma.webhookEvent.upsert = vi.fn().mockResolvedValue({});
        prisma.webhookEvent.update = vi.fn().mockResolvedValue({});

        await notices.processWebhookEvent(asEvent(notice));

        expect(prisma.webhookEvent.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: 'PROCESSED' }),
          }),
        );
      },
    );

    it('marks a notice whose handling failed FAILED and throws, so the provider sends it again', async () => {
      prisma.webhookEvent.findUnique = vi.fn().mockResolvedValue(null);
      prisma.webhookEvent.upsert = vi.fn().mockResolvedValue({});
      prisma.webhookEvent.update = vi.fn().mockResolvedValue({});

      await expect(
        notices.processWebhookEvent(
          asEvent({
            id: 'evt_unpaid',
            type: 'checkout.session.completed',
            data: {
              object: {
                id: 'cs_unpaid',
                mode: 'payment',
                payment_status: 'unpaid',
              },
            },
          }),
        ),
      ).rejects.toThrow('not paid');
      // Never over a PROCESSED written by a delivery that ran at once.
      expect(prisma.webhookEvent.updateMany).toHaveBeenCalledWith({
        where: { externalId: 'evt_unpaid', status: { not: 'PROCESSED' } },
        data: { status: 'FAILED' },
      });
    });

    it('still throws the failure of the handling when marking it FAILED fails too', async () => {
      prisma.webhookEvent.findUnique = vi.fn().mockResolvedValue(null);
      prisma.webhookEvent.upsert = vi.fn().mockResolvedValue({});
      prisma.webhookEvent.updateMany = vi
        .fn()
        .mockRejectedValue(new Error('db down'));

      await expect(
        notices.processWebhookEvent(
          asEvent({
            id: 'evt_unpaid_db',
            type: 'checkout.session.completed',
            data: {
              object: {
                id: 'cs_unpaid',
                mode: 'payment',
                payment_status: 'unpaid',
              },
            },
          }),
        ),
      ).rejects.toThrow('not paid');
    });
  });

  describe('Webhook Handler', () => {
    it('1. should skip already PROCESSED webhook events', async () => {
      prisma.webhookEvent.findUnique = vi.fn().mockResolvedValue({
        status: 'PROCESSED',
        externalId: 'evt_duplicate',
      });

      const event = {
        id: 'evt_duplicate',
        type: 'checkout.session.completed',
        data: {},
      };

      await expect(
        notices.processWebhookEvent(asEvent(event)),
      ).resolves.toBeUndefined();
      expect(prisma.webhookEvent.create).not.toHaveBeenCalled();
    });

    it('1b. should mark FAILED and rethrow when handler fails', async () => {
      prisma.webhookEvent.findUnique = vi.fn().mockResolvedValue(null);
      prisma.webhookEvent.create = vi.fn().mockResolvedValue({ id: 'wh_fail' });
      prisma.webhookEvent.update = vi.fn().mockResolvedValue({});
      paymentEvents.handleCheckoutSessionCompleted = vi
        .fn()
        .mockRejectedValue(new Error('db down'));

      const event = {
        id: 'evt_fail',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_1',
            mode: 'payment',
            payment_status: 'paid',
            amount_total: 1000,
            currency: 'eur',
            metadata: { type: 'PROMOTION', promotionId: 'promo_1' },
          },
        },
      };

      await expect(notices.processWebhookEvent(asEvent(event))).rejects.toThrow(
        'db down',
      );
      expect(prisma.webhookEvent.updateMany).toHaveBeenCalledWith({
        where: { externalId: 'evt_fail', status: { not: 'PROCESSED' } },
        data: { status: 'FAILED' },
      });
    });

    it('1c. should reprocess FAILED events', async () => {
      prisma.webhookEvent.findUnique = vi.fn().mockResolvedValue({
        status: 'FAILED',
        externalId: 'evt_retry',
      });
      prisma.webhookEvent.update = vi.fn().mockResolvedValue({});

      const event = {
        id: 'evt_retry',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_retry',
            mode: 'payment',
            payment_status: 'paid',
            amount_total: 5000,
            currency: 'eur',
            metadata: {
              type: 'PROMOTION',
              promotionId: 'promo_retry',
              userId: 'u1',
            },
          },
        },
      };

      await notices.processWebhookEvent(asEvent(event));
      expect(prisma.webhookEvent.create).not.toHaveBeenCalled();
      expect(paymentEvents.handleCheckoutSessionCompleted).toHaveBeenCalled();
      expect(prisma.webhookEvent.update).toHaveBeenCalledWith({
        where: { externalId: 'evt_retry' },
        data: { status: 'PROCESSED', processedAt: expect.any(Date) },
      });
    });

    it('2. should handle checkout.session.completed for platform subscription', async () => {
      const event = {
        id: 'evt_sub_123',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_sub_123',
            amount_total: 1000,
            currency: 'eur',
            subscription: 'sub_123',
            metadata: {
              userId: 'user1',
              planId: 'plan_elite',
            },
          },
        },
      };

      stripeService.getSubscription.mockResolvedValue({
        status: 'active',
        items: {
          data: [
            {
              current_period_start: Math.floor(Date.now() / 1000),
              current_period_end: Math.floor(Date.now() / 1000) + 2592000,
            },
          ],
        },
        cancel_at_period_end: false,
      });

      prisma.platformPlan.findUnique = vi.fn().mockResolvedValue({
        id: 'plan_elite',
        name: 'Elite',
      });
      prisma.user.findUnique = vi.fn().mockResolvedValue({
        id: 'user1',
        email: 'user1@test.com',
      });
      // The Profile holds no other plan.
      prisma.platformSubscription.findMany = vi.fn().mockResolvedValue([]);

      await notices.processWebhookEvent(asEvent(event));

      // The plan is recorded for a Profile of the person: none was named,
      // so the oldest one.
      expect(prisma.profile.findFirst).toHaveBeenCalledWith({
        where: { userId: 'user1' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
      });
      expect(prisma.platformSubscription.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            userId: 'user1',
            profileId: 'prof_1',
            addOn: false,
          }),
        }),
      );
      // Only the other plans of that Profile are looked at: a plan is never
      // weighed against the add-on beside it.
      expect(prisma.platformSubscription.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ profileId: 'prof_1', addOn: false }),
        }),
      );
      expect(stripeService.refundSubscriptionPayment).not.toHaveBeenCalled();
      expect(usersService.syncUserTier).toHaveBeenCalledWith('user1');
      // Retried after a withdrawal, the notice leaves the row CANCELLED.
      expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith({
        where: {
          stripeSubscriptionId: 'sub_123',
          withdrawnAt: { not: null },
          status: { not: SubscriptionStatus.CANCELLED },
        },
        data: { status: SubscriptionStatus.CANCELLED },
      });
      expect(
        vi.mocked(prisma.platformSubscription.upsert).mock
          .invocationCallOrder[0],
      ).toBeLessThan(
        vi
          .mocked(prisma.platformSubscription.updateMany)
          .mock.invocationCallOrder.at(-1)!,
      );
      expect(stripeService.cancelSubscription).not.toHaveBeenCalled();
      expect(emailService.sendSubscriptionReceipt).toHaveBeenCalled();
      expect(eventEmitter.emit).toHaveBeenCalledWith(
        'payment.alert',
        expect.objectContaining({
          eventType: 'Platform Subscription Checkout',
        }),
      );
      expect(prisma.webhookEvent.update).toHaveBeenCalled();
    });

    it('2a. keeps the start of the year moved to, and how often and how much it is charged, when the checkout notice comes after a move', async () => {
      const start = Math.floor(Date.now() / 1000);
      stripeService.getSubscription.mockResolvedValue({
        id: 'sub_moved',
        status: 'active',
        cancel_at_period_end: false,
        metadata: { moved_to_yearly: 'true' },
        items: {
          data: [
            {
              current_period_start: start,
              current_period_end: start + 365 * 86400,
              price: { unit_amount: 9990, recurring: { interval: 'year' } },
            },
          ],
        },
      });
      prisma.platformPlan.findUnique = vi
        .fn()
        .mockResolvedValue({ id: 'plan_premium', name: 'Premium' });
      prisma.platformSubscription.updateMany = vi
        .fn()
        .mockResolvedValue({ count: 1 });

      await notices.processWebhookEvent(
        asEvent({
          id: 'evt_sub_moved',
          type: 'checkout.session.completed',
          data: {
            object: {
              id: 'cs_sub_moved',
              amount_total: 999,
              currency: 'eur',
              subscription: 'sub_moved',
              metadata: { userId: 'user1', planId: 'plan_premium' },
            },
          },
        }),
      );

      // Set while the row is still monthly, before it takes the interval.
      expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith({
        where: { stripeSubscriptionId: 'sub_moved', billingInterval: 'month' },
        data: { contractStartedAt: new Date(start * 1000) },
      });
      expect(
        vi.mocked(prisma.platformSubscription.updateMany).mock
          .invocationCallOrder[0],
      ).toBeLessThan(
        vi.mocked(prisma.platformSubscription.upsert).mock
          .invocationCallOrder[0],
      );
      expect(prisma.platformSubscription.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            billingInterval: 'year',
            periodPriceCents: 9990,
          }),
          create: expect.objectContaining({
            billingInterval: 'year',
            periodPriceCents: 9990,
          }),
        }),
      );
    });

    it('2a2. never starts new 14 days for a plan bought yearly at checkout', async () => {
      const start = Math.floor(Date.now() / 1000);
      stripeService.getSubscription.mockResolvedValue({
        id: 'sub_year',
        status: 'active',
        cancel_at_period_end: false,
        metadata: {},
        items: {
          data: [
            {
              current_period_start: start,
              current_period_end: start + 365 * 86400,
              price: { unit_amount: 9990, recurring: { interval: 'year' } },
            },
          ],
        },
      });
      prisma.platformPlan.findUnique = vi
        .fn()
        .mockResolvedValue({ id: 'plan_premium', name: 'Premium' });
      prisma.platformSubscription.updateMany = vi
        .fn()
        .mockResolvedValue({ count: 1 });

      await notices.processWebhookEvent(
        asEvent({
          id: 'evt_sub_year',
          type: 'checkout.session.completed',
          data: {
            object: {
              id: 'cs_sub_year',
              amount_total: 9990,
              currency: 'eur',
              subscription: 'sub_year',
              metadata: { userId: 'user1', planId: 'plan_premium' },
            },
          },
        }),
      );

      const yearlyStart = vi
        .mocked(prisma.platformSubscription.updateMany)
        .mock.calls.find(
          ([args]) =>
            (args as { data?: Record<string, unknown> }).data
              ?.contractStartedAt !== undefined,
        );
      expect(yearlyStart).toBeUndefined();
    });

    it('2b. records Edits Studio Pro as an add-on, weighed only against another add-on, never the plan beside it', async () => {
      stripeService.getSubscription.mockResolvedValue({
        status: 'active',
        items: {
          data: [
            {
              current_period_start: Math.floor(Date.now() / 1000),
              current_period_end: Math.floor(Date.now() / 1000) + 2592000,
            },
          ],
        },
        cancel_at_period_end: false,
      });
      prisma.platformPlan.findUnique = vi.fn().mockResolvedValue({
        id: 'plan_studio',
        name: 'Edits Studio Pro',
        addOn: true,
      });
      prisma.user.findUnique = vi
        .fn()
        .mockResolvedValue({ id: 'user1', email: 'user1@test.com' });
      prisma.platformSubscription.findMany = vi.fn().mockResolvedValue([]);

      await notices.processWebhookEvent(
        asEvent({
          id: 'evt_studio',
          type: 'checkout.session.completed',
          data: {
            object: {
              id: 'cs_studio',
              amount_total: 799,
              currency: 'eur',
              subscription: 'sub_studio',
              metadata: { userId: 'user1', planId: 'plan_studio' },
            },
          },
        }),
      );

      expect(prisma.platformSubscription.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ profileId: 'prof_1', addOn: true }),
        }),
      );
      expect(prisma.platformSubscription.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({ addOn: true }),
        }),
      );
    });

    describe('2c. the add-on held when a plan that includes it is paid', () => {
      const DAY = 24 * 60 * 60 * 1000;
      // The add-on's period started on 1 November; today is 11 November.
      const addOnStart = new Date('2026-11-01T00:00:00.000Z');
      const today = new Date('2026-11-11T00:00:00.000Z');
      type Row = Record<string, any>;
      // The add-on's row as the database holds it: the conditional writes
      // change it only when their condition still holds.
      let addOnRow: Row;
      const addOn = (over: Row = {}): Row => ({
        id: 'sub_addon',
        profileId: 'prof_1',
        stripeSubscriptionId: 'stripe_addon',
        status: SubscriptionStatus.ACTIVE,
        currentPeriodStart: addOnStart,
        currentPeriodEnd: new Date(addOnStart.getTime() + 30 * DAY),
        withdrawnAt: null,
        endedInPlanAt: null,
        endedInPlanAttempts: null,
        endedInPlanEndAttempts: null,
        endedInPlanSettledAt: null,
        withdrawalClaimedAt: null,
        updatedAt: addOnStart,
        ...over,
      });
      const refundOf = (amount: number) => ({
        refund: {
          id: 're_addon',
          amount,
          currency: 'eur',
          status: 'succeeded',
        },
        refundedCents: amount,
      });
      const transient = () =>
        Object.assign(new Error('down'), { type: 'StripeConnectionError' });
      const refusedForGood = () =>
        Object.assign(new Error('This charge is disputed'), {
          type: 'StripeInvalidRequestError',
          code: 'charge_disputed',
        });
      const paid = (over: Row = {}) => ({
        id: 'in_addon',
        totalCents: 799,
        amountPaidCents: 799,
        paidCents: 799,
        creditCents: 0,
        currency: 'eur',
        periodStart: addOnStart,
        periodEnd: new Date(addOnStart.getTime() + 30 * DAY),
        paymentIntentId: 'pi_addon',
        ...over,
      });
      const order = (fn: { mock: { invocationCallOrder: number[] } }) =>
        fn.mock.invocationCallOrder[0];
      // Where the add-on is ended with the plan's row, and where it is
      // marked settled.
      const isEnd = (args: Row) => args.where?.addOn === true;
      const isSettled = (args: Row) =>
        args.where?.id === 'sub_addon' &&
        args.data?.endedInPlanSettledAt !== undefined;
      const callOf = (match: (args: Row) => boolean) =>
        vi
          .mocked(prisma.platformSubscription.updateMany)
          .mock.calls.find(([args]) => match(args as Row));
      const orderOf = (match: (args: Row) => boolean) => {
        const update = vi.mocked(prisma.platformSubscription.updateMany).mock;
        return update.invocationCallOrder[
          update.calls.findIndex(([args]) => match(args as Row))
        ];
      };
      const settledCalls = () =>
        vi
          .mocked(prisma.platformSubscription.updateMany)
          .mock.calls.filter(([args]) => isSettled(args as Row));
      const elitePaid = (id = 'evt_elite') =>
        notices.processWebhookEvent(
          asEvent({
            id,
            type: 'checkout.session.completed',
            data: {
              object: {
                id: `cs_${id}`,
                amount_total: 1999,
                currency: 'eur',
                subscription: 'sub_elite',
                metadata: {
                  userId: 'user1',
                  planId: 'plan_elite',
                  profileId: 'prof_1',
                },
              },
            },
          }),
        );

      beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(today);
        addOnRow = addOn();
        stripeService.getSubscription.mockResolvedValue({
          id: 'sub_elite',
          status: 'active',
          items: {
            data: [
              {
                current_period_start: today.getTime() / 1000,
                current_period_end: today.getTime() / 1000 + 30 * 86400,
              },
            ],
          },
          cancel_at_period_end: false,
        });
        prisma.platformPlan.findUnique = vi.fn().mockResolvedValue({
          id: 'plan_elite',
          name: 'Elite Creator',
          features: ['verified_badge', 'studio_pro'],
          addOn: false,
        });
        prisma.user.findUnique = vi
          .fn()
          .mockResolvedValue({ id: 'user1', email: 'user1@test.com' });
        // The plan just paid includes the Studio's Pro features.
        prisma.platformSubscription.count = vi.fn().mockResolvedValue(1);
        // The Profile holds no other plan; its add-on is the row above, found
        // to be settled while it is ended in the plan and not settled yet.
        prisma.platformSubscription.findMany = vi.fn(async (args: any) =>
          args.where?.addOn === true &&
          args.where?.endedInPlanAt?.not === null &&
          addOnRow.endedInPlanAt &&
          !addOnRow.endedInPlanSettledAt
            ? [{ ...addOnRow }]
            : [],
        ) as any;
        prisma.platformSubscription.updateMany = vi.fn(async (args: any) => {
          const where = args.where ?? {};
          if (where.addOn === true) {
            const holds =
              where.status.in.includes(addOnRow.status) &&
              !addOnRow.withdrawnAt &&
              !addOnRow.endedInPlanAt;
            if (!holds) return { count: 0 };
          } else if (where.id === 'sub_addon') {
            if (
              'endedInPlanSettledAt' in where &&
              addOnRow.endedInPlanSettledAt
            ) {
              return { count: 0 };
            }
            if (where.withdrawnAt === null && addOnRow.withdrawnAt) {
              return { count: 0 };
            }
            if (where.endedInPlanAt === null && addOnRow.endedInPlanAt) {
              return { count: 0 };
            }
          } else {
            return { count: 0 };
          }
          Object.assign(addOnRow, args.data, { updatedAt: new Date() });
          return { count: 1 };
        }) as any;
        stripeService.latestPaidInvoice = vi.fn().mockResolvedValue(paid());
        stripeService.refundSubscriptionPayment = vi
          .fn()
          .mockImplementation(async ({ amountInCents }) =>
            refundOf(amountInCents),
          );
        stripeService.endSubscriptionNow = vi
          .fn()
          .mockResolvedValue({ id: 'stripe_addon', status: 'canceled' });
        stripeService.voidOpenInvoices = vi.fn().mockResolvedValue(0);
        sentry.captureException.mockClear();
        sentry.captureMessage.mockClear();
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it("ends the add-on with the plan's row, then, once the plan's own work is done, ends it at the provider, voids its open invoices and refunds the unused part", async () => {
        await elitePaid();

        // Ended with the plan's row, in its transaction: from then on no
        // withdrawal can start on it.
        expect(callOf(isEnd)?.[0]).toEqual({
          where: {
            profileId: 'prof_1',
            addOn: true,
            withdrawnAt: null,
            endedInPlanAt: null,
            status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] },
          },
          data: {
            status: SubscriptionStatus.CANCELLED,
            cancelAtPeriodEnd: false,
            endedInPlanAt: today,
          },
        });
        expect(prisma.$transaction).toHaveBeenCalled();
        expect(
          order(vi.mocked(prisma.platformSubscription.upsert)),
        ).toBeLessThan(orderOf(isEnd));
        // The plan's own work first: benefits, receipt, the team's alert.
        expect(orderOf(isEnd)).toBeLessThan(order(usersService.syncUserTier));
        expect(order(usersService.syncUserTier)).toBeLessThan(
          order(stripeService.endSubscriptionNow),
        );
        expect(emailService.sendSubscriptionReceipt).toHaveBeenCalled();
        expect(order(eventEmitter.emit)).toBeLessThan(
          order(stripeService.endSubscriptionNow),
        );
        // At once, never at the end of its period, and before the refund,
        // so it is never charged again whatever the refund does.
        expect(stripeService.endSubscriptionNow).toHaveBeenCalledWith(
          'stripe_addon',
        );
        expect(stripeService.cancelSubscription).not.toHaveBeenCalled();
        expect(stripeService.voidOpenInvoices).toHaveBeenCalledWith(
          'stripe_addon',
        );
        expect(order(stripeService.endSubscriptionNow)).toBeLessThan(
          order(stripeService.voidOpenInvoices),
        );
        expect(order(stripeService.voidOpenInvoices)).toBeLessThan(
          order(stripeService.refundSubscriptionPayment),
        );
        // 799 x 20/30 = 532.67, rounded down, under a key of its own and of
        // the payment refunded, never a withdrawal's.
        expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledTimes(
          1,
        );
        expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledWith({
          paymentIntentId: 'pi_addon',
          amountInCents: 532,
          idempotencyKey: 'add-on-in-plan-stripe_addon-in_addon',
          metadata: {
            reason: 'add_on_in_plan',
            platformSubscriptionId: 'sub_addon',
          },
        });
        expect(stripeService.latestPaidInvoice).toHaveBeenCalledWith(
          'stripe_addon',
        );
        expect(callOf(isSettled)?.[0]).toEqual({
          where: {
            id: 'sub_addon',
            endedInPlanSettledAt: null,
            withdrawnAt: null,
          },
          data: {
            endedInPlanSettledAt: today,
            endedInPlanRefundCents: 532,
            endedInPlanRefundId: 're_addon',
            endedInPlanStaffOwesCents: 0,
          },
        });
        expect(sentry.captureMessage).not.toHaveBeenCalled();
        expect(prisma.webhookEvent.update).toHaveBeenCalledWith({
          where: { externalId: 'evt_elite' },
          data: { status: 'PROCESSED', processedAt: expect.any(Date) },
        });
      });

      it('works out the unused part from the moment the add-on ended, however late it is settled', async () => {
        // Ended with the plan on the 11th; the provider answered on the 21st.
        stripeService.endSubscriptionNow.mockRejectedValueOnce(transient());
        await elitePaid();
        vi.setSystemTime(new Date(today.getTime() + 10 * DAY));

        await expect(studioAddOn.settleAddOnsEndedInPlan()).resolves.toBe(1);

        expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledWith(
          expect.objectContaining({ amountInCents: 532 }),
        );
      });

      it('refunds the unused share of the year of a yearly add-on', async () => {
        const yearEnd = new Date(addOnStart.getTime() + 365 * DAY);
        addOnRow = addOn({ currentPeriodEnd: yearEnd });
        stripeService.latestPaidInvoice.mockResolvedValue(
          paid({
            totalCents: 7990,
            amountPaidCents: 7990,
            paidCents: 7990,
            periodEnd: yearEnd,
          }),
        );

        await elitePaid();

        // 7990 x 355/365 = 7771.10, rounded down.
        expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledWith(
          expect.objectContaining({ amountInCents: 7771 }),
        );
        expect(stripeService.endSubscriptionNow).toHaveBeenCalledWith(
          'stripe_addon',
        );
      });

      it('ends, with no refund, an add-on for which nothing was paid', async () => {
        for (const invoice of [
          null,
          paid({ totalCents: 0, amountPaidCents: 0, paidCents: 0 }),
        ]) {
          addOnRow = addOn();
          vi.mocked(stripeService.refundSubscriptionPayment).mockClear();
          stripeService.latestPaidInvoice.mockResolvedValue(invoice);

          await elitePaid(`evt_free_${invoice ? 'zero' : 'none'}`);

          expect(
            stripeService.refundSubscriptionPayment,
          ).not.toHaveBeenCalled();
          expect(stripeService.endSubscriptionNow).toHaveBeenCalledWith(
            'stripe_addon',
          );
          expect(addOnRow).toMatchObject({
            status: SubscriptionStatus.CANCELLED,
            endedInPlanSettledAt: today,
            endedInPlanRefundCents: 0,
            endedInPlanStaffOwesCents: 0,
          });
        }
        expect(sentry.captureMessage).not.toHaveBeenCalled();
      });

      it('ends an add-on cancelled at the end of its period too, while it is in force; never one withdrawn from', async () => {
        addOnRow = addOn({ cancelAtPeriodEnd: true });
        await elitePaid();
        expect(addOnRow).toMatchObject({
          status: SubscriptionStatus.CANCELLED,
          cancelAtPeriodEnd: false,
          endedInPlanAt: today,
        });

        vi.mocked(stripeService.endSubscriptionNow).mockClear();
        addOnRow = addOn({
          withdrawnAt: addOnStart,
          status: SubscriptionStatus.CANCELLED,
        });
        await elitePaid('evt_after_withdrawal');
        expect(addOnRow.endedInPlanAt).toBeNull();
        expect(stripeService.endSubscriptionNow).not.toHaveBeenCalled();
      });

      it('leaves the add-on alone beside a plan that does not include it', async () => {
        prisma.platformSubscription.count = vi.fn().mockResolvedValue(0);

        await elitePaid();

        expect(stripeService.refundSubscriptionPayment).not.toHaveBeenCalled();
        expect(stripeService.endSubscriptionNow).not.toHaveBeenCalled();
        expect(callOf(isEnd)).toBeUndefined();
        expect(addOnRow.status).toBe(SubscriptionStatus.ACTIVE);
      });

      it('tells the team what the card cannot take back: a part paid from the balance', async () => {
        // 400 by card and 399 from the customer balance; 20 of 30 days left.
        stripeService.latestPaidInvoice.mockResolvedValue(
          paid({ paidCents: 400 }),
        );

        await elitePaid();

        expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledWith(
          expect.objectContaining({ amountInCents: 266 }),
        );
        expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
        expect(sentry.captureMessage).toHaveBeenCalledWith(
          'Add-on stripe_addon of profile prof_1 ended beside a plan that includes it: 266 cents refunded; 266 cents are owed by staff',
          expect.objectContaining({
            tags: { area: 'add-on-in-plan' },
            extra: expect.objectContaining({ owedByStaffCents: 266 }),
          }),
        );
      });

      it.each([
        ['the refund', 'refundSubscriptionPayment'],
        ['the end at the provider', 'endSubscriptionNow'],
        ['voiding its invoices', 'voidOpenInvoices'],
      ])(
        "when %s fails, the plan's notice still completes; the hourly job finishes the add-on with the one refund",
        async (_step, failing) => {
          stripeService[failing].mockRejectedValueOnce(transient());

          await expect(elitePaid('evt_retry_addon')).resolves.toBeUndefined();

          // The plan's own work is done and the notice is processed.
          expect(usersService.syncUserTier).toHaveBeenCalledWith('user1');
          expect(emailService.sendSubscriptionReceipt).toHaveBeenCalledTimes(1);
          expect(eventEmitter.emit).toHaveBeenCalledWith(
            'payment.alert',
            expect.objectContaining({
              eventType: 'Platform Subscription Checkout',
            }),
          );
          expect(prisma.webhookEvent.update).toHaveBeenCalledWith({
            where: { externalId: 'evt_retry_addon' },
            data: { status: 'PROCESSED', processedAt: expect.any(Date) },
          });
          // The add-on is ended here, not settled yet; the failed try is
          // counted, for the step that failed only, and reported.
          expect(addOnRow).toMatchObject({
            status: SubscriptionStatus.CANCELLED,
            endedInPlanAt: today,
            endedInPlanSettledAt: null,
            ...(failing === 'refundSubscriptionPayment'
              ? { endedInPlanAttempts: 1, endedInPlanEndAttempts: null }
              : { endedInPlanAttempts: null, endedInPlanEndAttempts: 1 }),
          });
          expect(sentry.captureException).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'StripeConnectionError' }),
            expect.objectContaining({
              tags: { area: 'add-on-in-plan' },
              fingerprint: ['add-on-in-plan-unsettled', 'sub_addon'],
            }),
          );
          // Ended at the provider before any refund: a failed end refunds
          // nothing yet.
          if (failing !== 'refundSubscriptionPayment') {
            expect(
              stripeService.refundSubscriptionPayment,
            ).not.toHaveBeenCalled();
          }

          await expect(studioAddOn.settleAddOnsEndedInPlan()).resolves.toBe(1);

          expect(addOnRow).toMatchObject({
            endedInPlanSettledAt: today,
            endedInPlanRefundCents: 532,
          });
          // Asked again under the same key and metadata, the provider answers
          // with the refund already made, never a second one.
          const calls = vi.mocked(stripeService.refundSubscriptionPayment).mock
            .calls as Row[][];
          expect(calls.length).toBeGreaterThan(0);
          for (const [args] of calls) {
            expect(args).toMatchObject({
              amountInCents: 532,
              idempotencyKey: 'add-on-in-plan-stripe_addon-in_addon',
              metadata: {
                reason: 'add_on_in_plan',
                platformSubscriptionId: 'sub_addon',
              },
            });
          }
          expect(settledCalls()).toHaveLength(1);
          expect(emailService.sendSubscriptionReceipt).toHaveBeenCalledTimes(1);
        },
      );

      it('a refund the card or its bank refuses for good still ends the add-on at the provider, is told to staff once as owed, and is not tried again', async () => {
        stripeService.refundSubscriptionPayment.mockRejectedValue(
          refusedForGood(),
        );

        await elitePaid();

        // Never charged again beside the plan.
        expect(stripeService.endSubscriptionNow).toHaveBeenCalledWith(
          'stripe_addon',
        );
        expect(stripeService.voidOpenInvoices).toHaveBeenCalledWith(
          'stripe_addon',
        );
        expect(addOnRow).toMatchObject({
          status: SubscriptionStatus.CANCELLED,
          endedInPlanSettledAt: today,
          endedInPlanRefundCents: 0,
          endedInPlanStaffOwesCents: 532,
        });
        expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
        expect(sentry.captureMessage).toHaveBeenCalledWith(
          'Add-on stripe_addon of profile prof_1 ended beside a plan that includes it: 0 cents refunded; 532 cents are owed by staff',
          expect.objectContaining({
            level: 'warning',
            fingerprint: ['add-on-in-plan-owed', 'sub_addon'],
            extra: expect.objectContaining({
              owedByStaffCents: 532,
              refusal: 'StripeInvalidRequestError: charge_disputed',
            }),
          }),
        );
        expect(prisma.webhookEvent.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: 'PROCESSED' }),
          }),
        );

        // The hourly job does not try it again.
        await expect(studioAddOn.settleAddOnsEndedInPlan()).resolves.toBe(0);
        expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledTimes(
          1,
        );
        expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
      });

      it('a refund that keeps failing is left to staff after the last try, told once', async () => {
        addOnRow = addOn({
          status: SubscriptionStatus.CANCELLED,
          endedInPlanAt: today,
          endedInPlanAttempts: 23,
        });
        stripeService.refundSubscriptionPayment.mockRejectedValue(transient());

        await expect(studioAddOn.settleAddOnsEndedInPlan()).resolves.toBe(1);

        expect(addOnRow).toMatchObject({
          endedInPlanSettledAt: today,
          endedInPlanAttempts: 24,
          endedInPlanStaffOwesCents: 532,
        });
        expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
        expect(sentry.captureMessage).toHaveBeenCalledWith(
          expect.stringContaining('532 cents are owed by staff'),
          expect.anything(),
        );

        // Before the last try it is tried again, nothing owed yet.
        addOnRow = addOn({
          status: SubscriptionStatus.CANCELLED,
          endedInPlanAt: today,
          endedInPlanAttempts: 5,
        });
        await expect(studioAddOn.settleAddOnsEndedInPlan()).resolves.toBe(0);
        expect(addOnRow).toMatchObject({
          endedInPlanSettledAt: null,
          endedInPlanAttempts: 6,
        });
        expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
      });

      it('when its payments cannot be read, it is tried again, and after the last try left to staff with the amount to work out', async () => {
        addOnRow = addOn({
          status: SubscriptionStatus.CANCELLED,
          endedInPlanAt: today,
          endedInPlanAttempts: 5,
        });
        stripeService.latestPaidInvoice.mockRejectedValue(transient());

        // A try whose count cannot be written is simply tried again.
        vi.mocked(prisma.platformSubscription.updateMany).mockRejectedValueOnce(
          new Error('db down'),
        );
        await expect(studioAddOn.settleAddOnsEndedInPlan()).resolves.toBe(0);
        expect(addOnRow).toMatchObject({
          endedInPlanAttempts: 5,
          endedInPlanSettledAt: null,
        });

        await expect(studioAddOn.settleAddOnsEndedInPlan()).resolves.toBe(0);
        expect(addOnRow).toMatchObject({
          endedInPlanAttempts: 6,
          endedInPlanSettledAt: null,
        });
        expect(sentry.captureMessage).not.toHaveBeenCalled();

        addOnRow = addOn({
          status: SubscriptionStatus.CANCELLED,
          endedInPlanAt: today,
          endedInPlanAttempts: 23,
        });
        await expect(studioAddOn.settleAddOnsEndedInPlan()).resolves.toBe(1);
        expect(addOnRow).toMatchObject({
          endedInPlanSettledAt: today,
          endedInPlanAttempts: 24,
          endedInPlanRefundCents: 0,
          endedInPlanStaffOwesCents: null,
        });
        expect(stripeService.refundSubscriptionPayment).not.toHaveBeenCalled();
        expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
        expect(sentry.captureMessage).toHaveBeenCalledWith(
          expect.stringContaining(
            'the unused part could not be worked out and staff must refund it',
          ),
          expect.anything(),
        );
      });

      it('the hourly job takes the add-ons ended in a plan and not settled, the ones looked at longest ago first, a few at a time', async () => {
        await studioAddOn.settleAddOnsEndedInPlan(10);

        expect(prisma.platformSubscription.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              addOn: true,
              endedInPlanAt: { not: null },
              endedInPlanSettledAt: null,
            },
            orderBy: { updatedAt: 'asc' },
            take: 10,
          }),
        );
      });

      it('two tries at once settle the add-on once and tell the team once', async () => {
        stripeService.latestPaidInvoice.mockResolvedValue(
          paid({ paidCents: 400 }),
        );
        addOnRow = addOn({
          status: SubscriptionStatus.CANCELLED,
          endedInPlanAt: today,
        });

        await Promise.all([
          studioAddOn.settleAddOnsEndedInPlan(),
          studioAddOn.settleAddOnsEndedInPlan(),
        ]);

        expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
      });

      it('no withdrawal can start on an add-on ended in a plan, even while the provider has not ended it yet', async () => {
        stripeService.endSubscriptionNow.mockRejectedValueOnce(transient());
        await elitePaid();
        // The row as the database holds it, for the person's withdrawal.
        prisma.platformSubscription.findFirst = vi.fn(async (args: any) => {
          const where = args.where;
          return where.addOn === true &&
            (!where.status || where.status.in.includes(addOnRow.status)) &&
            // Nor as a withdrawal that stopped half-way.
            (where.endedInPlanAt !== null || !addOnRow.endedInPlanAt) &&
            (where.withdrawnAt !== null || !addOnRow.withdrawnAt)
            ? { ...addOnRow, userId: 'user1' }
            : null;
        }) as any;

        await expect(
          withdrawals.withdrawPlan('user1', 'prof_1', true),
        ).rejects.toMatchObject({ errorCode: 'SUBSCRIPTION_NOT_FOUND' });
        expect(stripeService.refundSubscriptionPayment).not.toHaveBeenCalled();

        await studioAddOn.settleAddOnsEndedInPlan();
        expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledTimes(
          1,
        );
      });

      it('a notice read before the provider ended the add-on never sets it running again', async () => {
        stripeService.getSubscription.mockResolvedValue({
          id: 'stripe_addon',
          status: 'active',
          cancel_at_period_end: false,
          items: {
            data: [
              {
                current_period_start: addOnStart.getTime() / 1000,
                current_period_end: addOnStart.getTime() / 1000 + 30 * 86400,
              },
            ],
          },
        });

        await notices.processWebhookEvent(
          asEvent({
            id: 'evt_addon_updated',
            type: 'customer.subscription.updated',
            data: { object: { id: 'stripe_addon' } },
          }),
        );

        expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith({
          where: {
            stripeSubscriptionId: 'stripe_addon',
            endedInPlanAt: { not: null },
            status: { not: SubscriptionStatus.CANCELLED },
          },
          data: { status: SubscriptionStatus.CANCELLED },
        });
      });

      it("a notice sent again after the add-on's end was recorded refunds nothing more", async () => {
        await elitePaid('evt_twice');
        await elitePaid('evt_twice_again');

        expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledTimes(
          1,
        );
        expect(stripeService.endSubscriptionNow).toHaveBeenCalledTimes(1);
      });

      it('counts as done an add-on the provider has already ended (its own end notice came first), and marks it once', async () => {
        stripeService.endSubscriptionNow.mockRejectedValueOnce(
          Object.assign(new Error('already canceled'), {
            type: 'StripeInvalidRequestError',
          }),
        );
        stripeService.getSubscription.mockImplementation(async (id: string) =>
          id === 'stripe_addon'
            ? { id, status: 'canceled', items: { data: [] } }
            : {
                id: 'sub_elite',
                status: 'active',
                cancel_at_period_end: false,
                items: {
                  data: [
                    {
                      current_period_start: today.getTime() / 1000,
                      current_period_end: today.getTime() / 1000 + 30 * 86400,
                    },
                  ],
                },
              },
        );

        await elitePaid();

        expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledTimes(
          1,
        );
        expect(settledCalls()).toHaveLength(1);
        expect(prisma.webhookEvent.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: 'PROCESSED' }),
          }),
        );
      });

      describe('a withdrawal of the add-on at the same moment: one refund, recorded once', () => {
        // The person's withdrawal reads the add-on running, as it was
        // before the plan's notice ended it.
        const readRunning = () => {
          const running = {
            ...addOnRow,
            userId: 'user1',
            planId: 'plan_studio',
            providerStartedAt: addOnStart,
            createdAt: addOnStart,
            contractStartedAt: null,
            billingInterval: 'month',
            plan: {
              id: 'plan_studio',
              name: 'Edits Studio Pro',
              priceCents: 799,
              currency: 'eur',
              features: ['studio_pro'],
            },
            profile: { username: 'ana' },
          };
          prisma.platformSubscription.findFirst = vi.fn(async (args: any) =>
            args.where?.addOn === true ? { ...running } : null,
          ) as any;
        };
        const refundReasons = () =>
          (
            vi.mocked(stripeService.refundSubscriptionPayment).mock
              .calls as Row[][]
          ).map(([args]) => args.metadata.reason);

        it('a withdrawal that finds the add-on ended in a plan once it has read it asks the provider nothing and marks nothing: the end refunds it', async () => {
          readRunning();
          await elitePaid();
          expect(addOnRow.endedInPlanSettledAt).toEqual(today);

          await withdrawals.withdrawPlan('user1', 'prof_1', true).catch(() => {
            // What the person is answered is not what is checked here.
          });

          expect(refundReasons()).toEqual(['add_on_in_plan']);
          expect(addOnRow).toMatchObject({
            withdrawnAt: null,
            endedInPlanRefundCents: 532,
          });
          expect(addOnRow.withdrawalRefundCents).toBeUndefined();
        });

        it('a withdrawal that claimed the add-on before it ended in a plan refunds it: the end leaves it to it while it runs, then settles it with nothing more', async () => {
          readRunning();
          let settledMeanwhile: number | undefined;
          // The plan is paid while the withdrawal is at the provider: the
          // add-on ends with the plan's row, and its settling is tried.
          stripeService.endSubscriptionNow.mockImplementationOnce(async () => {
            await elitePaid();
            settledMeanwhile = await studioAddOn.settleAddOnsEndedInPlan();
            return { id: 'stripe_addon', status: 'canceled' };
          });

          await withdrawals.withdrawPlan('user1', 'prof_1', true);

          expect(settledMeanwhile).toBe(0);
          expect(addOnRow).toMatchObject({
            endedInPlanAt: today,
            withdrawnAt: today,
            withdrawalRefundCents: 532,
            endedInPlanSettledAt: null,
          });

          await expect(studioAddOn.settleAddOnsEndedInPlan()).resolves.toBe(1);

          // One refund, the withdrawal's, under its own key; recorded once.
          expect(refundReasons()).toEqual(['withdrawal']);
          expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledWith(
            expect.objectContaining({
              idempotencyKey: 'plan-withdrawal-stripe_addon',
            }),
          );
          expect(addOnRow).toMatchObject({
            endedInPlanSettledAt: today,
            endedInPlanRefundCents: 0,
            endedInPlanStaffOwesCents: 0,
          });
          expect(sentry.captureMessage).not.toHaveBeenCalled();
        });

        it('a claim left by a withdrawal that stopped half-way holds the end back ten minutes at most', async () => {
          addOnRow = addOn({
            status: SubscriptionStatus.CANCELLED,
            endedInPlanAt: today,
            withdrawalClaimedAt: new Date(today.getTime() - 5 * 60 * 1000),
          });
          await expect(studioAddOn.settleAddOnsEndedInPlan()).resolves.toBe(0);
          expect(stripeService.endSubscriptionNow).not.toHaveBeenCalled();

          addOnRow.withdrawalClaimedAt = new Date(
            today.getTime() - 11 * 60 * 1000,
          );
          await expect(studioAddOn.settleAddOnsEndedInPlan()).resolves.toBe(1);
          expect(addOnRow).toMatchObject({
            endedInPlanSettledAt: today,
            endedInPlanRefundCents: 532,
          });
        });
      });

      it('a renewal the provider charged after the add-on ended (its end there kept failing) is refunded in full, beside the unused part of the period that held the end', async () => {
        addOnRow = addOn({
          status: SubscriptionStatus.CANCELLED,
          endedInPlanAt: today,
          endedInPlanEndAttempts: 30,
        });
        // The provider renewed it on 1 December, 799 by card.
        const renewalStart = new Date(addOnStart.getTime() + 30 * DAY);
        const renewal = paid({
          id: 'in_renewal',
          paymentIntentId: 'pi_renewal',
          periodStart: renewalStart,
          periodEnd: new Date(renewalStart.getTime() + 30 * DAY),
        });
        vi.setSystemTime(new Date(renewalStart.getTime() + 2 * DAY));
        stripeService.latestPaidInvoice.mockResolvedValue(renewal);
        (stripeService as any).paidInvoices = vi
          .fn()
          .mockResolvedValue([renewal, paid()]);

        await expect(studioAddOn.settleAddOnsEndedInPlan()).resolves.toBe(1);

        expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledWith({
          paymentIntentId: 'pi_renewal',
          amountInCents: 799,
          idempotencyKey: 'add-on-in-plan-stripe_addon-in_renewal',
          metadata: {
            reason: 'add_on_in_plan',
            platformSubscriptionId: 'sub_addon',
          },
        });
        // 799 x 20/30 from 11 November, as if it had ended there at once.
        expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledWith({
          paymentIntentId: 'pi_addon',
          amountInCents: 532,
          idempotencyKey: 'add-on-in-plan-stripe_addon-in_addon',
          metadata: {
            reason: 'add_on_in_plan',
            platformSubscriptionId: 'sub_addon',
          },
        });
        expect(addOnRow).toMatchObject({
          endedInPlanRefundCents: 799 + 532,
          endedInPlanRefundId: 're_addon,re_addon',
          endedInPlanStaffOwesCents: 0,
        });
        expect(sentry.captureMessage).not.toHaveBeenCalled();
      });

      it("an end at the provider that keeps failing never spends the refund's tries, and is told to staff once", async () => {
        addOnRow = addOn({
          status: SubscriptionStatus.CANCELLED,
          endedInPlanAt: today,
          endedInPlanAttempts: 23,
          endedInPlanEndAttempts: 22,
        });
        stripeService.endSubscriptionNow.mockRejectedValue(transient());

        for (let run = 0; run < 3; run++) {
          await expect(studioAddOn.settleAddOnsEndedInPlan()).resolves.toBe(0);
        }

        expect(addOnRow).toMatchObject({
          endedInPlanAttempts: 23,
          endedInPlanEndAttempts: 25,
          endedInPlanSettledAt: null,
        });
        expect(stripeService.refundSubscriptionPayment).not.toHaveBeenCalled();
        expect(sentry.captureMessage).toHaveBeenCalledTimes(1);
        expect(sentry.captureMessage).toHaveBeenCalledWith(
          'Add-on stripe_addon of profile prof_1 ended beside a plan that includes it could not be ended at the provider after 24 tries; staff must end it there (it is still tried every hour)',
          expect.objectContaining({
            fingerprint: ['add-on-in-plan-not-ended', 'sub_addon'],
          }),
        );

        // Once the provider answers, the refund still has its last try.
        stripeService.endSubscriptionNow.mockResolvedValue({
          id: 'stripe_addon',
          status: 'canceled',
        });
        await expect(studioAddOn.settleAddOnsEndedInPlan()).resolves.toBe(1);
        expect(addOnRow).toMatchObject({
          endedInPlanRefundCents: 532,
          endedInPlanStaffOwesCents: 0,
        });
      });
    });

    it('2a. records the plan for the Profile the checkout names, looked for among those of the person, and records nothing without one', async () => {
      const event = (id: string) => ({
        id,
        type: 'checkout.session.completed',
        data: {
          object: {
            id: `cs_${id}`,
            amount_total: 1000,
            currency: 'eur',
            subscription: `sub_${id}`,
            metadata: {
              userId: 'user1',
              planId: 'plan_elite',
              profileId: 'prof_named',
            },
          },
        },
      });
      stripeService.getSubscription.mockResolvedValue({
        status: 'active',
        items: {
          data: [{ current_period_start: 1, current_period_end: 2 }],
        },
        cancel_at_period_end: false,
      });
      prisma.profile.findFirst = vi
        .fn()
        .mockResolvedValue({ id: 'prof_named' });

      await notices.processWebhookEvent(asEvent(event('evt_named')));

      expect(prisma.profile.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: 'user1', id: 'prof_named' },
        }),
      );
      expect(prisma.platformSubscription.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({ profileId: 'prof_named' }),
          update: expect.objectContaining({ profileId: 'prof_named' }),
        }),
      );

      // A Profile that is not the person's is not found: nothing is recorded.
      vi.mocked(prisma.platformSubscription.upsert).mockClear();
      prisma.profile.findFirst = vi.fn().mockResolvedValue(null);
      await notices.processWebhookEvent(asEvent(event('evt_foreign')));
      expect(prisma.platformSubscription.upsert).not.toHaveBeenCalled();
    });

    describe('a second plan paid for a Profile that holds one (two tabs)', () => {
      const secondPlan = (id: string) =>
        asEvent({
          id,
          type: 'checkout.session.completed',
          data: {
            object: {
              id: `cs_${id}`,
              amount_total: 1999,
              currency: 'eur',
              subscription: 'sub_second',
              metadata: {
                userId: 'user1',
                planId: 'plan_business',
                profileId: 'prof_1',
              },
            },
          },
        });
      const atProvider = (status: string) => ({
        status,
        items: {
          data: [{ current_period_start: 1000, current_period_end: 2000 }],
        },
        cancel_at_period_end: false,
      });

      beforeEach(() => {
        prisma.profile.findFirst = vi.fn().mockResolvedValue({ id: 'prof_1' });
        prisma.platformPlan.findUnique = vi
          .fn()
          .mockResolvedValue({ id: 'plan_business', name: 'Business' });
        prisma.platformSubscription.findMany = vi
          .fn()
          .mockResolvedValue([{ stripeSubscriptionId: 'sub_held' }]);
        stripeService.latestPaidInvoice.mockResolvedValue({
          paymentIntentId: 'pi_second',
          paidCents: 1999,
          totalCents: 1999,
        });
        stripeService.endDuplicateSubscription = vi
          .fn()
          .mockResolvedValue(undefined);
      });

      it('ends the new one and pays it back in full; the plan held stays and nothing is recorded', async () => {
        stripeService.getSubscription.mockResolvedValue(atProvider('active'));

        await notices.processWebhookEvent(secondPlan('evt_second'));

        // Counted against the Profile's plans, an overdue one included.
        expect(prisma.platformSubscription.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              profileId: 'prof_1',
              addOn: false,
              status: {
                in: [
                  SubscriptionStatus.ACTIVE,
                  SubscriptionStatus.TRIALING,
                  SubscriptionStatus.PAST_DUE,
                ],
              },
              NOT: { stripeSubscriptionId: 'sub_second' },
            }),
          }),
        );
        expect(stripeService.endDuplicateSubscription).toHaveBeenCalledWith(
          'sub_second',
        );
        expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledWith({
          paymentIntentId: 'pi_second',
          amountInCents: 1999,
          idempotencyKey: 'duplicate_plan_sub_second',
          metadata: {
            reason: 'duplicate_plan',
            platformSubscriptionId: 'sub_second',
          },
        });
        // The plan held is never cancelled.
        expect(stripeService.cancelSubscription).not.toHaveBeenCalled();
        expect(prisma.platformSubscription.upsert).not.toHaveBeenCalled();
        expect(emailService.sendSubscriptionReceipt).not.toHaveBeenCalled();
        // The team is told, with nothing owed by them.
        expect(sentry.captureMessage).toHaveBeenCalledWith(
          expect.stringContaining(
            'sub_second of profile prof_1: ended and refunded',
          ),
          expect.objectContaining({
            extra: expect.objectContaining({ owedByStaffCents: 0 }),
          }),
        );
      });

      it.each(['unpaid', 'paused'])(
        'counts a held plan the provider holds as %s as standing',
        async (status) => {
          stripeService.getSubscription.mockImplementation(
            async (id: string) =>
              id === 'sub_held'
                ? { id, ...atProvider(status) }
                : { id, ...atProvider('active') },
          );

          await notices.processWebhookEvent(secondPlan(`evt_${status}`));

          expect(stripeService.endDuplicateSubscription).toHaveBeenCalledWith(
            'sub_second',
          );
          expect(prisma.platformSubscription.upsert).not.toHaveBeenCalled();
        },
      );

      it('refunds on a retry a duplicate already ended and marked, whatever the Profile holds by then', async () => {
        // The held plan was withdrawn meanwhile: nothing stands any more.
        prisma.platformSubscription.findMany = vi.fn().mockResolvedValue([]);
        stripeService.getSubscription.mockResolvedValue({
          ...atProvider('canceled'),
          metadata: { duplicate_plan: 'true' },
        });

        await notices.processWebhookEvent(secondPlan('evt_retry'));

        expect(stripeService.endDuplicateSubscription).not.toHaveBeenCalled();
        expect(stripeService.refundSubscriptionPayment).toHaveBeenCalledWith(
          expect.objectContaining({ paymentIntentId: 'pi_second' }),
        );
        expect(prisma.platformSubscription.upsert).not.toHaveBeenCalled();
      });

      it('tells the team what the customer balance paid, which no card refund returns', async () => {
        stripeService.getSubscription.mockResolvedValue(atProvider('active'));
        stripeService.latestPaidInvoice.mockResolvedValue({
          paymentIntentId: null,
          paidCents: 0,
          totalCents: 1999,
        });

        await notices.processWebhookEvent(secondPlan('evt_balance'));

        expect(stripeService.refundSubscriptionPayment).not.toHaveBeenCalled();
        expect(sentry.captureMessage).toHaveBeenCalledWith(
          expect.stringContaining(
            '1999 cents paid from the customer balance are owed by staff',
          ),
          expect.objectContaining({
            extra: expect.objectContaining({ owedByStaffCents: 1999 }),
          }),
        );
      });

      it('skips a held row with no provider subscription, and one the provider does not hold', async () => {
        prisma.platformSubscription.findMany = vi
          .fn()
          .mockResolvedValue([
            { stripeSubscriptionId: null },
            { stripeSubscriptionId: 'sub_gone' },
          ]);
        stripeService.getSubscription.mockImplementation(async (id: string) => {
          if (id === 'sub_gone') {
            throw Object.assign(new Error('No such subscription'), {
              type: 'StripeInvalidRequestError',
            });
          }
          return { id, ...atProvider('active') };
        });

        await notices.processWebhookEvent(secondPlan('evt_gone'));

        expect(stripeService.endDuplicateSubscription).not.toHaveBeenCalled();
        expect(prisma.platformSubscription.upsert).toHaveBeenCalled();
      });

      it('records the new plan when the provider has already ended the one held', async () => {
        stripeService.getSubscription.mockImplementation(async (id: string) =>
          id === 'sub_held'
            ? { id, ...atProvider('canceled') }
            : { id, ...atProvider('active') },
        );

        await notices.processWebhookEvent(secondPlan('evt_stale'));

        // The row held is brought up to date from the provider.
        expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              stripeSubscriptionId: 'sub_held',
            }),
            data: expect.objectContaining({
              status: SubscriptionStatus.CANCELLED,
            }),
          }),
        );
        expect(stripeService.endDuplicateSubscription).not.toHaveBeenCalled();
        expect(stripeService.refundSubscriptionPayment).not.toHaveBeenCalled();
        expect(prisma.platformSubscription.upsert).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { stripeSubscriptionId: 'sub_second' },
          }),
        );
      });

      it('fails the notice when the refund fails, so the provider sends it again', async () => {
        stripeService.getSubscription.mockResolvedValue(atProvider('active'));
        stripeService.refundSubscriptionPayment.mockRejectedValueOnce(
          new Error('down'),
        );

        await expect(
          notices.processWebhookEvent(secondPlan('evt_refund_down')),
        ).rejects.toThrow('down');
        expect(prisma.platformSubscription.upsert).not.toHaveBeenCalled();
      });
    });

    it('2c. ignores checkout.session.completed when subscription metadata is missing', async () => {
      const event = {
        id: 'evt_missing_meta',
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_nometa',
            metadata: {},
            subscription: null,
          },
        },
      };

      await notices.processWebhookEvent(asEvent(event));
      expect(stripeService.getSubscription).not.toHaveBeenCalled();
    });

    it('3. should handle customer.subscription.updated', async () => {
      const event = {
        id: 'evt_sub_upd_1',
        type: 'customer.subscription.updated',
        data: {
          object: {
            id: 'sub_456',
            status: 'past_due',
            items: {
              data: [
                {
                  current_period_start: 1_796_061_164,
                  current_period_end: 1_798_653_164,
                },
              ],
            },
            cancel_at_period_end: false,
          },
        },
      };

      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue({
        userId: 'user1',
        stripeSubscriptionId: 'sub_456',
      });

      stripeService.getSubscription.mockResolvedValue(event.data.object);
      await notices.processWebhookEvent(asEvent(event));

      expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith({
        where: written('sub_456'),
        data: {
          status: SubscriptionStatus.PAST_DUE,
          currentPeriodStart: new Date(1_796_061_164_000),
          currentPeriodEnd: new Date(1_798_653_164_000),
          cancelAtPeriodEnd: false,
          nextPlanId: null,
          nextPriceCents: null,
        },
      });

      expect(usersService.syncUserTier).toHaveBeenCalledWith('user1');
    });

    it("a late notice of a cancellation does not undo a resumption: the provider's current state is written", async () => {
      const period = {
        items: {
          data: [
            {
              current_period_start: 1_796_061_164,
              current_period_end: 1_798_653_164,
            },
          ],
        },
      };
      const event = {
        id: 'evt_sub_late',
        type: 'customer.subscription.updated',
        data: {
          object: {
            id: 'sub_late',
            status: 'active',
            cancel_at_period_end: true,
            ...period,
          },
        },
      };
      // Since the notice was sent, the plan was resumed.
      stripeService.getSubscription.mockResolvedValue({
        id: 'sub_late',
        status: 'active',
        cancel_at_period_end: false,
        ...period,
      });
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(null);

      await notices.processWebhookEvent(asEvent(event));

      expect(stripeService.getSubscription).toHaveBeenCalledWith('sub_late');
      expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith({
        where: written('sub_late'),
        data: expect.objectContaining({ cancelAtPeriodEnd: false }),
      });
    });

    it("when the provider does not hold the subscription here, the notice's own copy is written", async () => {
      const event = {
        id: 'evt_sub_fallback',
        type: 'customer.subscription.updated',
        data: {
          object: {
            id: 'sub_fb',
            status: 'active',
            cancel_at_period_end: true,
            items: {
              data: [
                {
                  current_period_start: 1_796_061_164,
                  current_period_end: 1_798_653_164,
                },
              ],
            },
          },
        },
      };
      stripeService.getSubscription.mockRejectedValue(
        Object.assign(new Error('No such subscription'), {
          type: 'StripeInvalidRequestError',
        }),
      );
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(null);

      await notices.processWebhookEvent(asEvent(event));

      expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith({
        where: written('sub_fb'),
        data: expect.objectContaining({ cancelAtPeriodEnd: true }),
      });
    });

    it('when the provider cannot be reached, nothing is written and the notice is tried again', async () => {
      const event = {
        id: 'evt_sub_transient',
        type: 'customer.subscription.updated',
        data: {
          object: {
            id: 'sub_tr',
            status: 'active',
            cancel_at_period_end: true,
            items: {
              data: [
                {
                  current_period_start: 1_796_061_164,
                  current_period_end: 1_798_653_164,
                },
              ],
            },
          },
        },
      };
      stripeService.getSubscription.mockRejectedValue(
        Object.assign(new Error('socket hang up'), {
          type: 'StripeConnectionError',
        }),
      );
      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue(null);

      await expect(notices.processWebhookEvent(asEvent(event))).rejects.toThrow(
        'socket hang up',
      );
      expect(prisma.platformSubscription.updateMany).not.toHaveBeenCalledWith(
        expect.objectContaining({
          where: written('sub_tr'),
        }),
      );
    });

    it('a subscription event with no billing period on its item is refused and writes nothing', async () => {
      const event = {
        id: 'evt_sub_no_item',
        type: 'customer.subscription.updated',
        data: {
          object: {
            id: 'sub_no_item',
            status: 'active',
            current_period_end: 2,
            cancel_at_period_end: false,
          },
        },
      };

      stripeService.getSubscription.mockResolvedValue(event.data.object);
      await expect(notices.processWebhookEvent(asEvent(event))).rejects.toThrow(
        'Subscription sub_no_item has no billing period',
      );
      expect(prisma.platformSubscription.updateMany).not.toHaveBeenCalled();
      expect(usersService.syncUserTier).not.toHaveBeenCalled();
    });

    it('4. should handle customer.subscription.deleted', async () => {
      const event = {
        id: 'evt_sub_del_1',
        type: 'customer.subscription.deleted',
        data: {
          object: {
            id: 'sub_789',
            status: 'canceled',
            items: {
              data: [
                {
                  current_period_start: 0,
                  current_period_end: Math.floor(Date.now() / 1000),
                },
              ],
            },
            cancel_at_period_end: false,
          },
        },
      };

      prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue({
        userId: 'user2',
        stripeSubscriptionId: 'sub_789',
      });

      stripeService.getSubscription.mockResolvedValue(event.data.object);
      await notices.processWebhookEvent(asEvent(event));

      expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith({
        where: written('sub_789'),
        data: expect.objectContaining({ status: SubscriptionStatus.CANCELLED }),
      });

      expect(usersService.syncUserTier).toHaveBeenCalledWith('user2');
    });

    it('6. should handle identity.verification_session.verified', async () => {
      const event = {
        id: 'evt_kyc_1',
        type: 'identity.verification_session.verified',
        data: {
          object: {
            metadata: { userId: 'user3' },
            verified_outputs: {
              dob: { year: 1990, month: 5, day: 15 },
            },
          },
        },
      };

      await notices.processWebhookEvent(asEvent(event));

      expect(identity.handleIdentityWebhook).toHaveBeenCalledWith(
        event.data.object,
      );
    });

    describe('invoice.payment_failed', () => {
      const failed = asEvent({
        id: 'evt_inv_fail',
        type: 'invoice.payment_failed',
        data: {
          object: {
            id: 'in_123',
            parent: { subscription_details: { subscription: 'sub_fail' } },
          },
        },
      });
      const atProvider = (status: string) => ({
        id: 'sub_fail',
        status,
        cancel_at_period_end: false,
        items: {
          data: [{ current_period_start: 1000, current_period_end: 2000 }],
        },
      });
      beforeEach(() => {
        prisma.platformSubscription.findFirst = vi.fn().mockResolvedValue({
          userId: 'u_fail',
        });
      });
      const statusWritten = () =>
        vi
          .mocked(prisma.platformSubscription.updateMany)
          .mock.calls.map(
            ([args]) => (args as { data: { status?: string } }).data.status,
          )
          .filter(Boolean);

      it('takes the overdue state the provider holds after a failed renewal', async () => {
        stripeService.getSubscription.mockResolvedValue(atProvider('past_due'));

        await notices.processWebhookEvent(failed);

        expect(stripeService.getSubscription).toHaveBeenCalledWith('sub_fail');
        expect(statusWritten()).toContain(SubscriptionStatus.PAST_DUE);
        expect(usersService.syncUserTier).toHaveBeenCalledWith('u_fail');
      });

      it('keeps a plan active, with its benefits, when only the charge of a move to the yearly price was declined', async () => {
        // pending_if_incomplete: the provider keeps the plan active at its
        // monthly price.
        stripeService.getSubscription.mockResolvedValue(atProvider('active'));

        await notices.processWebhookEvent(failed);

        expect(statusWritten()).toEqual(
          expect.arrayContaining([SubscriptionStatus.ACTIVE]),
        );
        expect(statusWritten()).not.toContain(SubscriptionStatus.PAST_DUE);
        expect(usersService.syncUserTier).toHaveBeenCalledWith('u_fail');
      });

      it('leaves a withdrawn plan ended', async () => {
        stripeService.getSubscription.mockResolvedValue(atProvider('past_due'));

        await notices.processWebhookEvent(failed);

        expect(prisma.platformSubscription.updateMany).toHaveBeenCalledWith({
          where: {
            stripeSubscriptionId: 'sub_fail',
            withdrawnAt: { not: null },
            status: { not: SubscriptionStatus.CANCELLED },
          },
          data: { status: SubscriptionStatus.CANCELLED },
        });
      });
    });

    it('applies nothing for a failed invoice of a subscription the provider does not hold', async () => {
      stripeService.getSubscription.mockRejectedValue(
        Object.assign(new Error('No such subscription'), {
          type: 'StripeInvalidRequestError',
        }),
      );

      await expect(
        notices.processWebhookEvent(
          asEvent({
            id: 'evt_inv_gone',
            type: 'invoice.payment_failed',
            data: {
              object: {
                id: 'in_gone',
                parent: { subscription_details: { subscription: 'sub_gone' } },
              },
            },
          }),
        ),
      ).resolves.toBeUndefined();
      expect(prisma.platformSubscription.updateMany).not.toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ stripeSubscriptionId: 'sub_gone' }),
        }),
      );
    });

    it('9. should handle unknown event gracefully', async () => {
      const event = {
        id: 'evt_unknown',
        type: 'unknown.event.type',
        data: {},
      };

      await expect(
        notices.processWebhookEvent(asEvent(event)),
      ).resolves.toBeUndefined();
      expect(prisma.webhookEvent.upsert).toHaveBeenCalled();
    });

    it('throws when the notice cannot be recorded, so the provider sends it again', async () => {
      prisma.webhookEvent.findUnique = vi.fn().mockResolvedValue(null);
      prisma.webhookEvent.upsert = vi
        .fn()
        .mockRejectedValue(new Error('DB connection drop'));

      await expect(
        notices.processWebhookEvent(
          asEvent({ id: 'evt_db_err', type: 'charge.succeeded', data: {} }),
        ),
      ).rejects.toThrow('DB connection drop');
    });

    it('safely catches error when marking webhook FAILED fails during dispatch error', async () => {
      prisma.webhookEvent.findUnique = vi.fn().mockResolvedValue(null);
      prisma.webhookEvent.create = vi.fn().mockResolvedValue({});
      prisma.webhookEvent.update = vi
        .fn()
        .mockRejectedValue(new Error('Secondary update error'));

      await expect(
        notices.processWebhookEvent(
          asEvent({
            id: 'evt_dispatch_fail',
            type: 'checkout.session.completed',
            data: { object: { metadata: { type: 'PROMOTION' } } },
          }),
        ),
      ).rejects.toThrow();
    });

    it('handles email receipt failure in platform subscription checkout without failing the webhook', async () => {
      emailService.sendSubscriptionReceipt = vi
        .fn()
        .mockRejectedValue(new Error('Email service error'));
      prisma.user.findUnique = vi
        .fn()
        .mockResolvedValue({ id: 'u_sub', email: 'sub@test.com' });
      prisma.platformPlan.findUnique = vi
        .fn()
        .mockResolvedValue({ id: 'p_sub', name: 'VIP Plan' });
      stripeService.getSubscription = vi.fn().mockResolvedValue({
        status: 'active',
        items: {
          data: [
            {
              current_period_start: 1_700_000_000,
              current_period_end: 1_702_592_000,
            },
          ],
        },
        cancel_at_period_end: false,
      });

      await expect(
        notices.processWebhookEvent(
          asEvent({
            id: 'evt_sub_notif_err',
            type: 'checkout.session.completed',
            data: {
              object: {
                id: 'cs_sub_notif',
                subscription: 'sub_stripe_1',
                amount_total: 1999,
                metadata: {
                  userId: 'u_sub',
                  planId: 'p_sub',
                  billingCycle: 'MONTHLY',
                },
              },
            },
          }),
        ),
      ).resolves.toBeUndefined();
    });

    it('hands a refund to the refund rules, never to the dispute ones', async () => {
      const charge = {
        payment_intent: 'pi_route',
        amount: 1000,
        amount_refunded: 500,
      };

      await notices.processWebhookEvent(
        asEvent({
          id: 'evt_refund_route',
          type: 'charge.refunded',
          data: { object: charge },
        }),
      );

      expect(refundEvents.handleChargeRefunded).toHaveBeenCalledWith(
        charge,
        expect.any(Function),
      );
      const stand = { refundedCents: 300, someFailed: true };
      stripeService.getRefundsOf.mockResolvedValue(stand);
      const [, readRefunds] = refundEvents.handleChargeRefunded.mock.calls[0];
      await expect(readRefunds('pi_route')).resolves.toBe(stand);
      expect(disputeEvents.syncDispute).not.toHaveBeenCalled();
      expect(disputeEvents.applyDisputeToPayment).not.toHaveBeenCalled();
    });

    it('hands over a refund cancelled, and no other change of one', async () => {
      for (const status of ['succeeded', 'canceled']) {
        await notices.processWebhookEvent(
          asEvent({
            id: `evt_${status}`,
            type: 'refund.updated',
            data: { object: { id: 're_1', status } },
          }),
        );
      }
      expect(refundEvents.handleRefundFailed).toHaveBeenCalledTimes(1);
      expect(refundEvents.handleRefundFailed).toHaveBeenCalledWith(
        { id: 're_1', status: 'canceled' },
        expect.any(Function),
      );
    });

    it('hands a refund that failed to its rules', async () => {
      const refund = { id: 're_1', payment_intent: 'pi_route' };
      await notices.processWebhookEvent(
        asEvent({
          id: 'evt_refund_failed',
          type: 'refund.failed',
          data: { object: refund },
        }),
      );
      expect(refundEvents.handleRefundFailed).toHaveBeenCalledWith(
        refund,
        expect.any(Function),
      );
      const stand = { refundedCents: 300, someFailed: true };
      stripeService.getRefundsOf.mockResolvedValue(stand);
      const [, readRefunds] = refundEvents.handleRefundFailed.mock.calls[0];
      await expect(readRefunds('pi_route')).resolves.toBe(stand);
    });

    it('mirrors a dispute when it is created, updated and closed, then applies it to its payment', async () => {
      const dispute = { id: 'dp_1', payment_intent: 'pi_route', amount: 999 };

      for (const type of [
        'charge.dispute.created',
        'charge.dispute.updated',
        'charge.dispute.closed',
      ]) {
        await notices.processWebhookEvent(
          asEvent({ id: `evt_${type}`, type, data: { object: dispute } }),
        );
      }

      expect(disputeEvents.syncDispute).toHaveBeenCalledTimes(3);
      expect(disputeEvents.syncDispute).toHaveBeenCalledWith(
        dispute,
        expect.any(Function),
      );
      expect(disputeEvents.applyDisputeToPayment).toHaveBeenCalledTimes(3);
      // The payment follows the dispute only once the dispute is mirrored.
      expect(
        disputeEvents.syncDispute.mock.invocationCallOrder[0],
      ).toBeLessThan(
        disputeEvents.applyDisputeToPayment.mock.invocationCallOrder[0],
      );
      expect(refundEvents.handleChargeRefunded).not.toHaveBeenCalled();
      expect(stripeService.getChargeOfPayment).not.toHaveBeenCalled();
    });

    it('reads what was given back for a dispute settled before it counted', async () => {
      const charge = { payment_intent: 'pi_p', amount: 5, amount_refunded: 5 };
      const send = (id: string, object: Record<string, unknown>) =>
        notices.processWebhookEvent(
          asEvent({ id, type: 'charge.dispute.closed', data: { object } }),
        );
      const prevented = { id: 'dp_p', amount: 5, status: 'prevented' };

      stripeService.getChargeOfPayment.mockResolvedValue(charge);
      await send('evt_p1', { ...prevented, payment_intent: 'pi_p' });
      await send('evt_p2', { ...prevented, payment_intent: { id: 'pi_o' } });
      expect(stripeService.getChargeOfPayment.mock.calls).toEqual([
        ['pi_p'],
        ['pi_o'],
      ]);
      expect(refundEvents.handleChargeRefunded).toHaveBeenCalledTimes(2);
      expect(refundEvents.handleChargeRefunded).toHaveBeenCalledWith(charge);

      // Nothing charged, or no payment named: nothing given back.
      stripeService.getChargeOfPayment.mockResolvedValue(null);
      await send('evt_p3', { ...prevented, payment_intent: 'pi_p' });
      await send('evt_p4', prevented);
      expect(refundEvents.handleChargeRefunded).toHaveBeenCalledTimes(2);
    });

    it('offers the mirror who was charged, read from the provider, and nobody when it cannot be read', async () => {
      const send = (object: Record<string, unknown>) =>
        notices.processWebhookEvent(
          asEvent({
            id: `evt_${String(object.id)}`,
            type: 'charge.dispute.updated',
            data: { object },
          }),
        );
      const asked = (call: number) =>
        (
          disputeEvents.syncDispute.mock.calls[call][1] as () => Promise<
            string | undefined
          >
        )();

      stripeService.getChargeCustomerId.mockResolvedValueOnce('cus_1');
      await send({ id: 'dp_a', amount: 1, charge: 'ch_a' });
      // Nothing is read until the mirror asks.
      expect(stripeService.getChargeCustomerId).not.toHaveBeenCalled();
      await expect(asked(0)).resolves.toBe('cus_1');
      expect(stripeService.getChargeCustomerId).toHaveBeenCalledWith('ch_a');

      stripeService.getChargeCustomerId.mockRejectedValueOnce(
        new Error('provider down'),
      );
      await send({ id: 'dp_b', amount: 1, charge: { id: 'ch_b' } });
      await expect(asked(1)).resolves.toBeUndefined();
      expect(stripeService.getChargeCustomerId).toHaveBeenLastCalledWith(
        'ch_b',
      );

      await send({ id: 'dp_c', amount: 1 });
      await expect(asked(2)).resolves.toBeUndefined();
      expect(stripeService.getChargeCustomerId).toHaveBeenCalledTimes(2);
    });

    it('delegates checkout.session.expired to paymentEvents.handleCheckoutSessionExpired', async () => {
      const session = {
        id: 'cs_exp_route',
        metadata: { type: 'PROMOTION', promotionId: 'promo_route' },
      };

      await notices.processWebhookEvent(
        asEvent({
          id: 'evt_exp_route',
          type: 'checkout.session.expired',
          data: { object: session },
        }),
      );

      expect(paymentEvents.handleCheckoutSessionExpired).toHaveBeenCalledWith(
        session,
      );
    });

    it('delegates checkout.session.completed for promotions to paymentEvents.handleCheckoutSessionCompleted, and keeps platform subscriptions inline', async () => {
      const promotionSession = {
        id: 'cs_route',
        metadata: { type: 'PROMOTION', promotionId: 'promo_route' },
      };
      await notices.processWebhookEvent(
        asEvent({
          id: 'evt_route_promotion',
          type: 'checkout.session.completed',
          data: { object: promotionSession },
        }),
      );
      expect(paymentEvents.handleCheckoutSessionCompleted).toHaveBeenCalledWith(
        promotionSession,
      );

      paymentEvents.handleCheckoutSessionCompleted.mockClear();
      await notices.processWebhookEvent(
        asEvent({
          id: 'evt_route_subscription',
          type: 'checkout.session.completed',
          data: {
            object: {
              id: 'cs_sub_route',
              metadata: {},
              subscription: null,
            },
          },
        }),
      );
      expect(
        paymentEvents.handleCheckoutSessionCompleted,
      ).not.toHaveBeenCalled();
    });

    it("ignores a checkout made on another account than CircleSfera's", async () => {
      const warn = vi
        .spyOn((service as any).logger, 'warn')
        .mockImplementation(() => {});

      await notices.processWebhookEvent(
        asEvent({
          id: 'evt_route_foreign',
          type: 'checkout.session.completed',
          account: 'acct_other',
          data: {
            object: {
              id: 'cs_foreign',
              metadata: { type: 'PROMOTION', planId: 'p' },
            },
          },
        }),
      );

      expect(
        paymentEvents.handleCheckoutSessionCompleted,
      ).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        "Checkout cs_foreign on account acct_other is not CircleSfera's; ignored",
      );
    });
  });
});
