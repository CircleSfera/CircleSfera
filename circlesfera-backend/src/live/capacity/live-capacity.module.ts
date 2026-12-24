import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { LiveRecordingModule } from '../recording/live-recording.module.js';
import { LiveCapacityService } from './live-capacity.service.js';

// How many lives and recordings run now, for the Backoffice's Operations
// page.
@Module({
  imports: [PrismaModule, LiveRecordingModule],
  providers: [LiveCapacityService],
  exports: [LiveCapacityService],
})
export class LiveCapacityModule {}
