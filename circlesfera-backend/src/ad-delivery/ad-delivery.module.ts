import { Module } from '@nestjs/common';
import { ExperimentsModule } from '../experiments/experiments.module.js';
import { AdDeliveryService } from './ad-delivery.service.js';
import { AdFalseViewsService } from './ad-false-views.service.js';
import { AdRetentionController } from './ad-retention.controller.js';
import { AdRetentionService } from './ad-retention.service.js';
import { HiddenAdvertisersService } from './hidden-advertisers.service.js';
import { PlacementsController } from './placements.controller.js';

@Module({
  imports: [ExperimentsModule],
  controllers: [PlacementsController, AdRetentionController],
  providers: [
    AdDeliveryService,
    AdFalseViewsService,
    AdRetentionService,
    HiddenAdvertisersService,
  ],
  exports: [AdDeliveryService, AdRetentionService],
})
export class AdDeliveryModule {}
