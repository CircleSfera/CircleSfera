import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { AdminAction } from '@prisma/client';
import { AppException } from '../../../../common/errors/app.exception.js';
import { GUEST_PLACE_STATUSES } from '../../../../live/live-guest.policy.js';
import { LiveRoomsService } from '../../../../live/live-rooms.service.js';
import { LiveRecordingService } from '../../../../live/recording/live-recording.service.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { LogAdminActionUseCase } from './log-admin-action.use-case.js';

// What staff are answered. The whole row holds more than an answer can carry,
// as the size of its recording.
const ANSWERED = { id: true, status: true, endedAt: true } as const;

@Injectable()
export class EndLiveStreamUseCase {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(LogAdminActionUseCase)
    private readonly logAdminAction: LogAdminActionUseCase,
    @Inject(LiveRecordingService)
    private readonly recording: LiveRecordingService,
    @Inject(LiveRoomsService)
    private readonly rooms: LiveRoomsService,
  ) {}

  async execute(adminId: string, streamId: string) {
    const stream = await this.prisma.liveStream.findUnique({
      where: { id: streamId },
      select: ANSWERED,
    });
    if (!stream) {
      throw AppException.NotFound(
        ErrorCode.STREAM_NOT_FOUND,
        'Live stream not found',
      );
    }
    if (stream.status === 'ENDED') {
      return stream;
    }

    const updated = await this.prisma.liveStream.update({
      where: { id: streamId },
      // Its recording is kept for staff to review and never offered to the
      // host. No replay address is set here: there is no file behind one
      // until the recording is made into its replay.
      data: { status: 'ENDED', endedAt: new Date(), endedByStaff: true },
      select: ANSWERED,
    });
    // Its guests invited or on air are out of it.
    await this.prisma.liveGuest.updateMany({
      where: { streamId, status: { in: [...GUEST_PLACE_STATUSES] } },
      data: { status: 'LEFT', endedAt: new Date() },
    });
    await this.recording.stop(streamId);
    // Whoever is still in the room is taken out: ending it here alone
    // would leave the broadcast running for those already watching.
    await this.rooms.closeRoom(streamId);

    await this.logAdminAction.execute(
      adminId,
      AdminAction.MANUAL_OVERRIDE,
      'live_stream',
      streamId,
      'Admin force-ended live stream',
    );

    return updated;
  }
}
