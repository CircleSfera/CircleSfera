import { Module } from '@nestjs/common';
import { StripeModule } from '../stripe/stripe.module.js';
import { AdCampaignsController } from './ad-campaigns.controller.js';
import { AdCampaignsService } from './ad-campaigns.service.js';
import { AdPaymentsService } from './ad-payments.service.js';
import { AdSetsService } from './ad-sets.service.js';
import { AdsService } from './ads.service.js';
import { AdsAccessService } from './ads-access.service.js';

@Module({
  imports: [StripeModule],
  controllers: [AdCampaignsController],
  providers: [
    AdsAccessService,
    AdCampaignsService,
    AdSetsService,
    AdsService,
    AdPaymentsService,
  ],
})
export class AdCampaignsModule {}
