import { Module } from '@nestjs/common';
import { AdDeliveryService } from './ad-delivery.service.js';
import { PlacementsController } from './placements.controller.js';

@Module({
  controllers: [PlacementsController],
  providers: [AdDeliveryService],
  exports: [AdDeliveryService],
})
export class AdDeliveryModule {}
