import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module.js';
import { StripeModule } from '../stripe/stripe.module.js';
import { AdAccessWithdrawalsController } from './ad-access-withdrawals.controller.js';
import { AdAccessWithdrawalsService } from './ad-access-withdrawals.service.js';
import { AdCampaignsController } from './ad-campaigns.controller.js';
import { AdCampaignsService } from './ad-campaigns.service.js';
import { AdFiguresService } from './ad-figures.service.js';
import { AdPaymentsService } from './ad-payments.service.js';
import { AdRefundsService } from './ad-refunds.service.js';
import { AdReviewController } from './ad-review.controller.js';
import { AdReviewService } from './ad-review.service.js';
import { AdSetsService } from './ad-sets.service.js';
import { AdsService } from './ads.service.js';
import { AdsAccessService } from './ads-access.service.js';

@Module({
  imports: [StripeModule, PaymentsModule],
  controllers: [
    AdCampaignsController,
    AdAccessWithdrawalsController,
    AdReviewController,
  ],
  providers: [
    AdsAccessService,
    AdCampaignsService,
    AdSetsService,
    AdsService,
    AdFiguresService,
    AdPaymentsService,
    AdRefundsService,
    AdReviewService,
    AdAccessWithdrawalsService,
  ],
  exports: [AdReviewService, AdAccessWithdrawalsService],
})
export class AdCampaignsModule {}
