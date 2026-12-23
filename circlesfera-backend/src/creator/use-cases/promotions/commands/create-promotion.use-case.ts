import { ErrorCode } from '@circlesfera/shared';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PromotionStatus, PromotionTargetType } from '@prisma/client';
import { eurosToCents } from '../../../../common/constants/promotion.constants.js';
import { withdrawalConsentMetadata } from '../../../../common/consumer/withdrawal-consent.js';
import { AppException } from '../../../../common/errors/app.exception.js';
import { assertPayerOfAge } from '../../../../common/policies/payer-age.policy.js';
import {
  AWAITING_MODERATION,
  MODERATION_PASSED_POST,
  MODERATION_PASSED_STORY,
} from '../../../../common/policies/removed-content.policy.js';
import { assertRealMoneyAllowed } from '../../../../common/policies/test-account.policy.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { StripeService } from '../../../../stripe/stripe.service.js';
import { SYSTEM_SETTING_KEYS } from '../../../../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../../../../system-settings/system-settings.service.js';

@Injectable()
export class CreatePromotionUseCase {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeService) private readonly stripeService: StripeService,
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(SystemSettingsService)
    private readonly systemSettings: SystemSettingsService,
  ) {}

  // One's own content still waiting for automatic moderation: promoted once
  // it is checked, so the person is told to wait rather than that it is gone.
  private async assertNotAwaitingModeration(
    kind: 'post' | 'story',
    owned: { id: string; profileId: { in: string[] } },
  ): Promise<void> {
    const where = { ...owned, ...AWAITING_MODERATION, deletedAt: null };
    const waiting =
      kind === 'post'
        ? await this.prisma.post.findFirst({ where, select: { id: true } })
        : await this.prisma.story.findFirst({ where, select: { id: true } });
    if (waiting) {
      throw AppException.BadRequest(
        ErrorCode.CONTENT_UNDER_REVIEW,
        'This content can be promoted once it has been checked.',
      );
    }
  }

  async execute(
    userId: string,
    targetType: string,
    targetId: string,
    durationDays: number,
    dailyBudget: number,
    currency = 'EUR',
    countries?: string[],
  ) {
    // Nobody buys a promotion while they are not on sale.
    if (
      !(await this.systemSettings.isEnabled(
        SYSTEM_SETTING_KEYS.PROMOTIONS_ON_SALE,
      ))
    ) {
      throw new AppException(
        ErrorCode.PROMOTIONS_NOT_ON_SALE,
        HttpStatus.FORBIDDEN,
        'Promotions are not on sale.',
      );
    }
    await assertRealMoneyAllowed(this.prisma, userId);
    await assertPayerOfAge(this.prisma, userId);
    // Only Profiles in good standing promote: one banned, or suspended
    // now, pays for nothing, even while another Profile of the account
    // keeps it signed in.
    const ownedProfiles = await this.prisma.profile.findMany({
      where: {
        userId,
        isAccountBanned: false,
        OR: [{ suspendedUntil: null }, { suspendedUntil: { lte: new Date() } }],
      },
      select: { id: true },
    });
    const profileIds = ownedProfiles.map((p) => p.id);

    // Only one's own content that automatic moderation checked and passed,
    // published, and not removed, deleted or archived, is promoted: the same
    // rule as what may be sold. Content waiting for that check is told so.
    const owned = { id: targetId, profileId: { in: profileIds } };
    if (targetType === 'post' || targetType === 'frame') {
      const post = await this.prisma.post.findFirst({
        where: {
          ...owned,
          ...MODERATION_PASSED_POST,
          scheduledStatus: 'PUBLISHED',
        },
        select: {
          id: true,
          visibility: true,
          profile: { select: { privacyLevel: true } },
        },
      });
      if (!post) {
        await this.assertNotAwaitingModeration('post', owned);
        throw AppException.NotFound(ErrorCode.POST_NOT_FOUND, 'Post not found');
      }
      // The feed promotes only what everyone may see: nobody pays for what
      // would be shown to no one.
      if (
        post.visibility !== 'PUBLIC' ||
        post.profile.privacyLevel !== 'PUBLIC'
      ) {
        throw AppException.BadRequest(
          ErrorCode.PROMOTION_CONTENT_NOT_PUBLIC,
          'Only a public post of a public Profile can be promoted.',
        );
      }
    } else if (targetType === 'story') {
      const story = await this.prisma.story.findFirst({
        where: {
          ...owned,
          ...MODERATION_PASSED_STORY,
          scheduledStatus: 'PUBLISHED',
        },
        select: { id: true },
      });
      if (!story) {
        await this.assertNotAwaitingModeration('story', owned);
        throw AppException.NotFound(
          ErrorCode.STORY_NOT_FOUND,
          'Story not found',
        );
      }
    } else if (targetType === 'profile') {
      if (!profileIds.includes(targetId)) {
        throw AppException.NotFound(
          ErrorCode.PROFILE_NOT_FOUND,
          'Profile not found',
        );
      }
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, stripeCustomerId: true },
    });

    if (!user) throw new Error('User not found');

    const typeMap: Record<string, PromotionTargetType> = {
      post: PromotionTargetType.POST,
      frame: PromotionTargetType.POST,
      story: PromotionTargetType.STORY,
      profile: PromotionTargetType.PROFILE,
    };

    const endDate = new Date();
    endDate.setDate(endDate.getDate() + durationDays);

    // The whole budget is the budget per day times the days, worked out here
    // in cents: it is the amount charged.
    const dailyBudgetCents = eurosToCents(dailyBudget);
    const budgetCents = dailyBudgetCents * durationDays;

    // Paused payments are refused before a promotion waiting for payment is
    // written down.
    await this.stripeService.assertPaymentsEnabled();
    const promotion = await this.prisma.promotion.create({
      data: {
        userId,
        targetType:
          typeMap[targetType.toLowerCase()] || PromotionTargetType.POST,
        targetId,
        budgetCents,
        dailyBudgetCents,
        currency,
        endDate,
        countries: countries?.length ? countries.join(',') : null,
        status: PromotionStatus.PENDING,
      },
    });

    const frontendUrl = this.configService.get<string>('FRONTEND_URL');
    const session = await this.stripeService.createCheckoutSession({
      customer: user.stripeCustomerId || undefined,
      customer_email: user.stripeCustomerId ? undefined : user.email,
      ...this.stripeService.cardOnlyPaymentMethods(),
      line_items: [
        {
          price_data: {
            currency: currency.toLowerCase(),
            product_data: {
              name: `Promotion: ${targetType.toUpperCase()}`,
              description: `Promotion for ${durationDays} days`,
            },
            unit_amount: budgetCents,
            // The budget includes VAT, as the plans' prices do: the provider
            // works out the VAT inside it for where the buyer is.
            tax_behavior: 'inclusive',
          },
          quantity: 1,
        },
      ],
      automatic_tax: { enabled: true },
      billing_address_collection: 'required',
      ...(user.stripeCustomerId && {
        customer_update: { address: 'auto' as const, name: 'auto' as const },
      }),
      mode: 'payment',
      success_url: `${frontendUrl}/creator/ads?promotion=success&id=${promotion.id}`,
      cancel_url: `${frontendUrl}/creator/ads?promotion=cancelled`,
      metadata: {
        promotionId: promotion.id,
        userId: userId,
        type: 'PROMOTION',
        ...withdrawalConsentMetadata(),
      },
      // Copied to the charge: a refund told before the payment is known by it.
      payment_intent_data: {
        metadata: { type: 'PROMOTION', promotionId: promotion.id },
      },
    });

    await this.prisma.promotion.update({
      where: { id: promotion.id },
      data: { stripePaymentIntentId: session.id },
    });

    return {
      url: session.url,
      promotionId: promotion.id,
    };
  }
}
