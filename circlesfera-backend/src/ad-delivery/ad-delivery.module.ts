import { Module } from '@nestjs/common';
import { AdDeliveryService } from './ad-delivery.service.js';
import { HiddenAdvertisersService } from './hidden-advertisers.service.js';
import { PlacementsController } from './placements.controller.js';

@Module({
  controllers: [PlacementsController],
  providers: [AdDeliveryService, HiddenAdvertisersService],
  exports: [AdDeliveryService],
})
export class AdDeliveryModule {}
