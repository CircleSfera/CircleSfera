import { Module } from '@nestjs/common';
import { PostsModule } from '../../posts/posts.module.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { UploadsModule } from '../../uploads/uploads.module.js';
import { LiveRecordingService } from './live-recording.service.js';
import { LiveRecordingsController } from './live-recordings.controller.js';
import { LiveRecordingsService } from './live-recordings.service.js';

@Module({
  imports: [PrismaModule, UploadsModule, PostsModule],
  controllers: [LiveRecordingsController],
  providers: [LiveRecordingService, LiveRecordingsService],
  exports: [LiveRecordingService],
})
export class LiveRecordingModule {}
