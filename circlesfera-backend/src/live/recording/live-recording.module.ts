import { Module } from '@nestjs/common';
import { PostsModule } from '../../posts/posts.module.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { UploadsModule } from '../../uploads/uploads.module.js';
import { LiveMediaServer } from '../live-media-server.service.js';
import { LiveRoomsService } from '../live-rooms.service.js';
import { LiveRecordingService } from './live-recording.service.js';
import { LiveRecordingCheckService } from './live-recording-check.service.js';
import { LiveRecordingsController } from './live-recordings.controller.js';
import { LiveRecordingsService } from './live-recordings.service.js';

@Module({
  imports: [PrismaModule, UploadsModule, PostsModule],
  controllers: [LiveRecordingsController],
  providers: [
    LiveMediaServer,
    LiveRoomsService,
    LiveRecordingService,
    LiveRecordingCheckService,
    LiveRecordingsService,
  ],
  exports: [LiveRecordingService, LiveRoomsService],
})
export class LiveRecordingModule {}
