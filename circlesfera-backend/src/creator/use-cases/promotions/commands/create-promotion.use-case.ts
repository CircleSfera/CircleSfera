import { type AdLanguage, ErrorCode } from '@circlesfera/shared';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PromotionStatus, PromotionTargetType } from '@prisma/client';
import { eurosToCents } from '../../../../common/constants/promotion.constants.js';
import { withdrawalConsentMetadata } from '../../../../common/consumer/withdrawal-consent.js';
import { AppException } from '../../../../common/errors/app.exception.js';
import { assertNothingTakenBack } from '../../../../common/payments/payment-disputes.js';
import { assertPayerOfAge } from '../../../../common/policies/payer-age.policy.js';
import { assertRealMoneyAllowed } from '../../../../common/policies/test-account.policy.js';
import {
  PROMOTABLE_POST_SELECT,
  whyNotPromotable,
} from '../../../../common/promotions/promotable-post.js';
import {
  PROMOTABLE_STORY_SELECT,
  type PromotableStory,
  whyStoryNotSold,
} from '../../../../common/promotions/promotable-story.js';
import { promotionEndDate } from '../../../../common/promotions/promotion-end.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { StripeService } from '../../../../stripe/stripe.service.js';
import { StripeCheckoutService } from '../../../../stripe/stripe-checkout.service.js';
import { SYSTEM_SETTING_KEYS } from '../../../../system-settings/system-settings.constants.js';
import { SystemSettingsService } from '../../../../system-settings/system-settings.service.js';

// The provider takes a payment page that closes from 30 minutes to 24 hours
// after it is made. An hour is left on the long side, for a clock that differs
// from ours; on the short side a story with less than an hour left
// (STORY_PROMOTION_MIN_LEFT_MS) is not sold.
const STORY_CHECKOUT_MAX_MS = 23 * 60 * 60 * 1000;

@Injectable()
export class CreatePromotionUseCase {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeService) private readonly stripeService: StripeService,
    @Inject(StripeCheckoutService)
    private readonly stripeCheckout: StripeCheckoutService,
    @Inject(ConfigService) private readonly configService: ConfigService,
    @Inject(SystemSettingsService)
    private readonly systemSettings: SystemSettingsService,
  ) {}

  async execute(
    userId: string,
    targetType: string,
    targetId: string,
    durationDays: number,
    dailyBudget: number,
    currency = 'EUR',
    countries?: string[],
    languages?: AdLanguage[],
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
    await assertNothingTakenBack(this.prisma, userId);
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
    const now = new Date();
    let story: PromotableStory | null = null;
    if (targetType === 'post' || targetType === 'frame') {
      const post = await this.prisma.post.findFirst({
        where: owned,
        select: PROMOTABLE_POST_SELECT,
      });
      const refusal = whyNotPromotable(post);
      if (refusal) {
        throw new AppException(
          refusal,
          refusal === ErrorCode.POST_NOT_FOUND
            ? HttpStatus.NOT_FOUND
            : HttpStatus.BAD_REQUEST,
          'This post cannot be promoted now.',
        );
      }
    } else if (targetType === 'story') {
      story = await this.prisma.story.findFirst({
        where: owned,
        select: PROMOTABLE_STORY_SELECT,
      });
      const refusal = whyStoryNotSold(story, durationDays, now);
      if (refusal) {
        throw new AppException(
          refusal,
          refusal === ErrorCode.STORY_NOT_FOUND
            ? HttpStatus.NOT_FOUND
            : HttpStatus.BAD_REQUEST,
          'This story cannot be promoted now for those days.',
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
      select: { email: true, stripeCustomerId: true, locale: true },
    });

    if (!user) throw new Error('User not found');

    const typeMap: Record<string, PromotionTargetType> = {
      post: PromotionTargetType.POST,
      frame: PromotionTargetType.POST,
      story: PromotionTargetType.STORY,
      profile: PromotionTargetType.PROFILE,
    };

    const endDate = promotionEndDate(durationDays, now, story);

    // The whole budget is the budget per day times the days, worked out here
    // in cents: it is the amount charged.
    const dailyBudgetCents = eurosToCents(dailyBudget);
    const budgetCents = dailyBudgetCents * durationDays;

    // Paused payments are refused before a promotion waiting for payment is
    // written down.
    await this.stripeCheckout.assertPaymentsEnabled();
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
        languages: languages ?? [user.locale],
        status: PromotionStatus.PENDING,
      },
    });

    const frontendUrl = this.configService.get<string>('FRONTEND_URL');
    const session = await this.stripeCheckout.createCheckoutSession({
      customer: user.stripeCustomerId || undefined,
      customer_email: user.stripeCustomerId ? undefined : user.email,
      ...this.stripeService.cardOnlyPaymentMethods(),
      line_items: [
        {
          price_data: {
            currency: currency.toLowerCase(),
            product_data: story
              ? {
                  name: 'Story promotion',
                  description: `Your story promoted for ${durationDays === 1 ? '1 day' : `${durationDays} days`}, or until it ends`,
                }
              : {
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
      // Nobody pays for a story that is over: its page closes with it.
      ...(story && {
        expires_at: Math.floor(
          Math.min(endDate.getTime(), now.getTime() + STORY_CHECKOUT_MAX_MS) /
            1000,
        ),
      }),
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
