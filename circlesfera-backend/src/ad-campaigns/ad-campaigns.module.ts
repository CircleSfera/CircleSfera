import { Module } from '@nestjs/common';
import { AdCampaignsController } from './ad-campaigns.controller.js';
import { AdCampaignsService } from './ad-campaigns.service.js';
import { AdSetsService } from './ad-sets.service.js';
import { AdsService } from './ads.service.js';
import { AdsAccessService } from './ads-access.service.js';

@Module({
  controllers: [AdCampaignsController],
  providers: [AdsAccessService, AdCampaignsService, AdSetsService, AdsService],
})
export class AdCampaignsModule {}
