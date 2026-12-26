import { ErrorCode } from '@circlesfera/shared';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { StripeService } from '../../../../stripe/stripe.service.js';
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

  it('promotes only a story of one’s own that passed moderation, and says when it is not found or still being checked', async () => {
    mockPrismaService.profile.findMany.mockResolvedValue([{ id: 'p-1' }]);
    mockPrismaService.story.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 's-new' });

    await expect(
      useCase.execute('u-1', 'story', 's-gone', 1, 10),
    ).rejects.toMatchObject({ errorCode: ErrorCode.STORY_NOT_FOUND });
    await expect(
      useCase.execute('u-1', 'story', 's-new', 1, 10),
    ).rejects.toMatchObject({ errorCode: ErrorCode.CONTENT_UNDER_REVIEW });
    expect(mockPrismaService.story.findFirst).toHaveBeenNthCalledWith(1, {
      where: {
        id: 's-gone',
        profileId: { in: ['p-1'] },
        moderationStatus: 'VISIBLE',
        moderationPassedAt: { not: null },
        deletedAt: null,
        scheduledStatus: 'PUBLISHED',
      },
      select: { id: true },
    });
    expect(mockPrismaService.promotion.create).not.toHaveBeenCalled();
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
