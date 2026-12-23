import { forwardRef, Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { SocketModule } from '../socket/socket.module.js';
import { LiveCapacityModule } from './capacity/live-capacity.module.js';
import { LiveController } from './live.controller.js';
import { LiveService } from './live.service.js';
import { LiveHostPresenceService } from './live-host-presence.service.js';
import { LiveKitTokenService } from './live-kit-token.service.js';
import { LiveRoomWebhookController } from './live-room-webhook.controller.js';
import { LiveRoomWebhookService } from './live-room-webhook.service.js';
import { LiveScheduleController } from './live-schedule.controller.js';
import { LiveScheduleService } from './live-schedule.service.js';
import { LiveStartNoticeService } from './live-start-notice.service.js';
import { LiveRecordingModule } from './recording/live-recording.module.js';

@Module({
  imports: [
    PrismaModule,
    NotificationsModule,
    LiveRecordingModule,
    LiveCapacityModule,
    forwardRef(() => SocketModule),
  ],
  // The scheduled lives' routes first: `/live/scheduled` is not a live's id.
  controllers: [
    LiveScheduleController,
    LiveController,
    LiveRoomWebhookController,
  ],
  providers: [
    LiveService,
    LiveKitTokenService,
    LiveHostPresenceService,
    LiveStartNoticeService,
    LiveScheduleService,
    LiveRoomWebhookService,
  ],
  exports: [LiveService],
})
export class LiveModule {}
