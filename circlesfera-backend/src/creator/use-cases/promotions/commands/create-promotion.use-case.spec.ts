import { ErrorCode } from '@circlesfera/shared';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { StripeService } from '../../../../stripe/stripe.service.js';
import { StripeCheckoutService } from '../../../../stripe/stripe-checkout.service.js';
import { SYSTEM_SETTING_KEYS } from '../../../../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../../../../system-settings/system-settings.service.js';
import { CreatePromotionUseCase } from './create-promotion.use-case.js';

// Whoever pays here is 18 or older, unless a test says otherwise; the rule is
// tested on its own (payer-age.policy.spec.ts).
const payerAge = vi.hoisted(() => ({
  assertPayerOfAge: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../../common/policies/payer-age.policy.js', () => payerAge);

// A post that may be promoted, as it is read.
const sellable = (over: Record<string, unknown> = {}) => ({
  id: 'post-100',
  moderationStatus: 'VISIBLE',
  moderationPassedAt: new Date(),
  deletedAt: null,
  archivedAt: null,
  scheduledStatus: 'PUBLISHED',
  visibility: 'PUBLIC',
  contentRating: 'GENERAL',
  profile: { privacyLevel: 'PUBLIC' },
  ...over,
});

describe('CreatePromotionUseCase', () => {
  let useCase: CreatePromotionUseCase;

  const mockPrismaService = {
    profile: {
      findMany: vi.fn(),
    },
    post: {
      findFirst: vi.fn(),
    },
    story: {
      findFirst: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
    promotion: {
      create: vi.fn(),
      update: vi.fn(),
    },
    paymentDispute: { findMany: vi.fn().mockResolvedValue([]) },
    adCampaignPayment: { findMany: vi.fn().mockResolvedValue([]) },
  };

  const mockStripeService = {
    assertPaymentsEnabled: vi.fn().mockResolvedValue(undefined),
    createCheckoutSession: vi.fn(),
    cardOnlyPaymentMethods: vi.fn(() => ({
      payment_method_configuration: 'pmc_cardonly',
    })),
  };

  const mockConfigService = {
    get: vi.fn().mockReturnValue('https://app.circlesfera.com'),
  };

  // Promotions are on sale unless a test says otherwise.
  const settings = { isEnabled: vi.fn() };

  beforeEach(async () => {
    settings.isEnabled.mockReset().mockResolvedValue(true);
    vi.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CreatePromotionUseCase,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: StripeService, useValue: mockStripeService },
        { provide: StripeCheckoutService, useValue: mockStripeService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: SystemSettingsService, useValue: settings },
      ],
    }).compile();

    useCase = module.get<CreatePromotionUseCase>(CreatePromotionUseCase);
  });

  it('asks a buyer who is not a customer yet for the address the VAT needs, saving nothing on a customer', async () => {
    mockPrismaService.profile.findMany.mockResolvedValue([{ id: 'p-1' }]);
    mockPrismaService.post.findFirst.mockResolvedValue(sellable());
    mockPrismaService.user.findUnique.mockResolvedValue({
      id: 'u-1',
      email: 'creator@example.com',
      stripeCustomerId: null,
      locale: 'en',
    });
    mockPrismaService.promotion.create.mockResolvedValue({ id: 'promo-1' });
    mockStripeService.createCheckoutSession.mockResolvedValue({
      id: 'cs_1',
      url: 'https://checkout.stripe.com/pay/cs_1',
    });

    await useCase.execute('u-1', 'post', 'post-100', 7, 50, 'EUR');

    const params = mockStripeService.createCheckoutSession.mock.calls[0][0];
    expect(params).toMatchObject({
      customer_email: 'creator@example.com',
      automatic_tax: { enabled: true },
      billing_address_collection: 'required',
    });
    expect(params).not.toHaveProperty('customer_update');
    // With no language said, the one the buyer uses the app in.
    expect(mockPrismaService.promotion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ languages: ['en'] }),
    });
  });

  it('creates promotion and checkout session when target post is owned by user', async () => {
    mockPrismaService.profile.findMany.mockResolvedValue([{ id: 'p-1' }]);
    mockPrismaService.post.findFirst.mockResolvedValue(sellable());
    mockPrismaService.user.findUnique.mockResolvedValue({
      id: 'u-1',
      email: 'creator@example.com',
      stripeCustomerId: 'cus_123',
    });
    mockPrismaService.promotion.create.mockResolvedValue({
      id: 'promo-123',
      userId: 'u-1',
    });
    mockStripeService.createCheckoutSession.mockResolvedValue({
      id: 'cs_123',
      url: 'https://checkout.stripe.com/pay/cs_123',
    });

    const result = await useCase.execute(
      'u-1',
      'post',
      'post-100',
      7,
      50,
      'EUR',
      ['ES'],
      ['es'],
    );

    expect(mockPrismaService.promotion.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ countries: 'ES', languages: ['es'] }),
    });
    // Only one's own post.
    expect(mockPrismaService.post.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'post-100', profileId: { in: ['p-1'] } },
      }),
    );
    expect(mockStripeService.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({
        line_items: [
          expect.objectContaining({
            price_data: expect.objectContaining({
              // €50 a day for 7 days, worked out by the server.
              unit_amount: 35000,
              product_data: expect.objectContaining({
                name: 'Promotion: POST',
                description: 'Promotion for 7 days',
              }),
              // VAT inside the budget, worked out by the provider.
              tax_behavior: 'inclusive',
            }),
          }),
        ],
        automatic_tax: { enabled: true },
        billing_address_collection: 'required',
        // The address is saved on the customer the buyer already is.
        customer_update: { address: 'auto', name: 'auto' },
        // A refund told before the payment is known by what the charge says.
        payment_intent_data: {
          metadata: { type: 'PROMOTION', promotionId: 'promo-123' },
        },
      }),
    );
    expect(result.url).toBe('https://checkout.stripe.com/pay/cs_123');
    expect(mockPrismaService.promotion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          budgetCents: 35000,
          dailyBudgetCents: 5000,
        }),
      }),
    );
    // Whoever pays is 18 or older with a verified identity.
    expect(payerAge.assertPayerOfAge).toHaveBeenCalledWith(
      expect.anything(),
      'u-1',
    );
  });

  it('creates no promotion when whoever pays is not 18 or older', async () => {
    payerAge.assertPayerOfAge.mockRejectedValueOnce(
      Object.assign(new Error('under age'), { errorCode: 'PAYER_UNDER_AGE' }),
    );
    await expect(
      useCase.execute('u-1', 'post', 'post-100', 7, 50),
    ).rejects.toMatchObject({ errorCode: 'PAYER_UNDER_AGE' });
    expect(mockPrismaService.promotion.create).not.toHaveBeenCalled();
    expect(mockStripeService.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('sells nothing to whoever has with them the money of advertising that was shown', async () => {
    mockPrismaService.paymentDispute.findMany.mockResolvedValueOnce([
      { transaction: { adPaymentId: 'ad-payment-1' } },
    ]);
    mockPrismaService.adCampaignPayment.findMany.mockResolvedValueOnce([
      { status: 'PAID', budgetCents: 1000, refundBudgetCents: 600 },
    ]);
    await expect(
      useCase.execute('user-1', 'post', 'post-100', 7, 50, 'EUR'),
    ).rejects.toMatchObject({ errorCode: ErrorCode.PAYMENT_TAKEN_BACK });
    expect(mockPrismaService.promotion.create).not.toHaveBeenCalled();
  });

  it('writes down no promotion while payments are paused', async () => {
    mockPrismaService.profile.findMany.mockResolvedValue([{ id: 'p-1' }]);
    mockPrismaService.post.findFirst.mockResolvedValue(sellable());
    mockPrismaService.user.findUnique.mockResolvedValue({
      id: 'u-1',
      email: 'creator@example.com',
      stripeCustomerId: 'cus_123',
    });
    const paused = new Error('payments paused');
    mockStripeService.assertPaymentsEnabled.mockRejectedValueOnce(paused);

    await expect(
      useCase.execute('u-1', 'post', 'post-100', 7, 50),
    ).rejects.toBe(paused);
    expect(mockPrismaService.promotion.create).not.toHaveBeenCalled();
    expect(mockStripeService.createCheckoutSession).not.toHaveBeenCalled();
  });

  it.each([
    ['a post for followers', 'FOLLOWERS', 'PUBLIC'],
    ['a post of a private Profile', 'PUBLIC', 'PRIVATE'],
  ])(
    'sells no promotion of %s, which nobody would be shown',
    async (_what, visibility, privacyLevel) => {
      mockPrismaService.profile.findMany.mockResolvedValue([{ id: 'p-1' }]);
      mockPrismaService.post.findFirst.mockResolvedValue(
        sellable({ visibility, profile: { privacyLevel } }),
      );

      await expect(
        useCase.execute('u-1', 'post', 'post-100', 7, 50),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.PROMOTION_CONTENT_NOT_PUBLIC,
      });
      expect(mockPrismaService.promotion.create).not.toHaveBeenCalled();
      expect(mockStripeService.createCheckoutSession).not.toHaveBeenCalled();
    },
  );

  it('rejects promotion when target post is not owned by user', async () => {
    mockPrismaService.profile.findMany.mockResolvedValue([{ id: 'p-1' }]);
    mockPrismaService.post.findFirst.mockResolvedValue(null);

    await expect(
      useCase.execute('u-1', 'post', 'post-unowned', 7, 50),
    ).rejects.toMatchObject({ errorCode: ErrorCode.POST_NOT_FOUND });

    expect(mockStripeService.createCheckoutSession).not.toHaveBeenCalled();
    expect(mockPrismaService.promotion.create).not.toHaveBeenCalled();
  });

  it('promotes nothing of a Profile banned or suspended now', async () => {
    // Only the account's Profiles in good standing come back.
    mockPrismaService.profile.findMany.mockResolvedValue([]);
    mockPrismaService.post.findFirst.mockResolvedValue(null);

    await expect(
      useCase.execute('u-1', 'post', 'post-of-suspended', 7, 50),
    ).rejects.toMatchObject({ errorCode: ErrorCode.POST_NOT_FOUND });
    expect(mockPrismaService.profile.findMany).toHaveBeenCalledWith({
      where: {
        userId: 'u-1',
        isAccountBanned: false,
        OR: [
          { suspendedUntil: null },
          { suspendedUntil: { lte: expect.any(Date) } },
        ],
      },
      select: { id: true },
    });
    expect(mockPrismaService.promotion.create).not.toHaveBeenCalled();
  });

  it('says to wait for content still being checked, and promotes nothing', async () => {
    mockPrismaService.profile.findMany.mockResolvedValue([{ id: 'p-1' }]);
    mockPrismaService.post.findFirst.mockResolvedValue(
      sellable({ id: 'post-new', moderationPassedAt: null }),
    );

    await expect(
      useCase.execute('u-1', 'frame', 'post-new', 7, 50),
    ).rejects.toMatchObject({ errorCode: ErrorCode.CONTENT_UNDER_REVIEW });
    expect(mockPrismaService.promotion.create).not.toHaveBeenCalled();
  });

  describe('of a story', () => {
    const NOW = new Date('2026-06-15T12:00:00Z');
    const MINUTE = 60_000;
    const HOUR = 60 * MINUTE;
    const inMs = (ms: number) => new Date(NOW.getTime() + ms);
    // A story that may be promoted, as it is read.
    const story = (over: Record<string, unknown> = {}) => ({
      id: 's-1',
      moderationStatus: 'VISIBLE',
      moderationPassedAt: NOW,
      deletedAt: null,
      expiresAt: inMs(20 * HOUR),
      scheduledStatus: 'PUBLISHED',
      isCloseFriendsOnly: false,
      profile: { privacyLevel: 'PUBLIC', isAccountBanned: false },
      ...over,
    });
    const buy = (days: number, dailyBudget = 10) =>
      useCase.execute('u-1', 'story', 's-1', days, dailyBudget);
    const written = () =>
      mockPrismaService.promotion.create.mock.calls[0][0].data;
    const page = () => mockStripeService.createCheckoutSession.mock.calls[0][0];

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: NOW });
      mockPrismaService.profile.findMany.mockResolvedValue([{ id: 'p-1' }]);
      mockPrismaService.user.findUnique.mockResolvedValue({
        email: 'creator@example.com',
        stripeCustomerId: null,
        locale: 'es',
      });
      mockPrismaService.promotion.create.mockResolvedValue({ id: 'promo-1' });
      mockStripeService.createCheckoutSession.mockResolvedValue({
        id: 'cs_1',
        url: 'https://checkout.stripe.com/pay/cs_1',
      });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      // The days chosen, what the story has left, the end and the page's.
      [1, 20 * HOUR, 20 * HOUR, 20 * HOUR],
      [1, 40 * HOUR, 24 * HOUR, 23 * HOUR],
      [2, 40 * HOUR, 40 * HOUR, 23 * HOUR],
      [2, 24 * HOUR + 1000, 24 * HOUR + 1000, 23 * HOUR],
      [1, HOUR, HOUR, HOUR],
    ])(
      'for %i days with %i ms left ends after %i ms at most and its page closes after %i',
      async (days, left, ends, closes) => {
        mockPrismaService.story.findFirst.mockResolvedValue(
          story({ expiresAt: inMs(left) }),
        );

        await buy(days);

        expect(written()).toMatchObject({
          targetType: 'STORY',
          targetId: 's-1',
          endDate: inMs(ends),
          dailyBudgetCents: 1000,
          budgetCents: 1000 * days,
          status: 'PENDING',
        });
        expect(page().line_items[0].price_data.unit_amount).toBe(1000 * days);
        expect(page().expires_at).toBe(inMs(closes).getTime() / 1000);
        // What the provider takes: from 30 minutes to 24 hours.
        const minutes = page().expires_at / 60 - NOW.getTime() / MINUTE;
        expect(minutes).toBeGreaterThan(30);
        expect(minutes).toBeLessThan(24 * 60);
      },
    );

    it('says on the payment page what is bought, and keeps the consent as for a post', async () => {
      mockPrismaService.story.findFirst.mockResolvedValue(
        story({ expiresAt: inMs(40 * HOUR) }),
      );
      await buy(1);
      await buy(2);
      const [one, two] = mockStripeService.createCheckoutSession.mock.calls.map(
        ([params]) => params,
      );
      expect(one.line_items[0].price_data.product_data).toEqual({
        name: 'Story promotion',
        description: 'Your story promoted for 1 day, or until it ends',
      });
      expect(two.line_items[0].price_data.product_data.description).toBe(
        'Your story promoted for 2 days, or until it ends',
      );

      mockPrismaService.post.findFirst.mockResolvedValue(sellable());
      await useCase.execute('u-1', 'post', 'post-100', 7, 10);
      const post = mockStripeService.createCheckoutSession.mock.lastCall?.[0];
      expect(Object.keys(one.metadata)).toEqual(Object.keys(post.metadata));
      // The page of a post stays open as long as the provider leaves it.
      expect(post).not.toHaveProperty('expires_at');
    });

    it.each([
      ['not there, or somebody else’s', null, 1, 'STORY_NOT_FOUND', 404],
      ['ended', { expiresAt: NOW }, 1, 'STORY_NOT_FOUND', 404],
      ['deleted', { deletedAt: NOW }, 1, 'STORY_NOT_FOUND', 404],
      [
        'for close friends',
        { isCloseFriendsOnly: true },
        1,
        'PROMOTION_CONTENT_NOT_PUBLIC',
        400,
      ],
      [
        'of a private Profile',
        { profile: { privacyLevel: 'PRIVATE', isAccountBanned: false } },
        1,
        'PROMOTION_CONTENT_NOT_PUBLIC',
        400,
      ],
      [
        'still being checked',
        { moderationPassedAt: null },
        1,
        'CONTENT_UNDER_REVIEW',
        400,
      ],
      [
        'with 59 minutes left',
        { expiresAt: inMs(59 * MINUTE) },
        1,
        'PROMOTION_STORY_ENDING_SOON',
        400,
      ],
      [
        'with 20 hours left, for 2 days',
        { expiresAt: inMs(20 * HOUR) },
        2,
        'PROMOTION_LONGER_THAN_STORY',
        400,
      ],
      [
        'with 24 hours left, for 2 days',
        { expiresAt: inMs(24 * HOUR) },
        2,
        'PROMOTION_LONGER_THAN_STORY',
        400,
      ],
    ])(
      'sells nothing of one %s',
      async (_what, over, days, errorCode, status) => {
        mockPrismaService.story.findFirst.mockResolvedValue(
          over && story(over),
        );

        await expect(buy(days)).rejects.toMatchObject({ errorCode, status });
        expect(mockPrismaService.promotion.create).not.toHaveBeenCalled();
        expect(mockStripeService.createCheckoutSession).not.toHaveBeenCalled();
      },
    );

    it('looks only among those of one’s own Profiles in good standing', async () => {
      mockPrismaService.story.findFirst.mockResolvedValue(story());
      await buy(1);
      expect(mockPrismaService.story.findFirst).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          where: { id: 's-1', profileId: { in: ['p-1'] } },
        }),
      );
    });
  });

  it('rejects promotion when target profile is not owned by user', async () => {
    mockPrismaService.profile.findMany.mockResolvedValue([{ id: 'p-1' }]);

    await expect(
      useCase.execute('u-1', 'profile', 'p-other', 3, 20),
    ).rejects.toMatchObject({ errorCode: ErrorCode.PROFILE_NOT_FOUND });

    expect(mockStripeService.createCheckoutSession).not.toHaveBeenCalled();
  });

  it('sells no promotion while promotions are not on sale, before anything else', async () => {
    settings.isEnabled.mockResolvedValue(false);
    const refused = await useCase
      .execute('user-1', 'post', 'post-1', 7, 10)
      .catch((e: unknown) => e);
    expect(refused).toMatchObject({
      errorCode: ErrorCode.PROMOTIONS_NOT_ON_SALE,
    });
    expect((refused as { getStatus: () => number }).getStatus()).toBe(403);
    expect(settings.isEnabled).toHaveBeenCalledWith(
      SYSTEM_SETTING_KEYS.PROMOTIONS_ON_SALE,
    );
    expect(mockPrismaService.promotion.create).not.toHaveBeenCalled();
    expect(mockStripeService.createCheckoutSession).not.toHaveBeenCalled();
  });
});
