import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AdminAction } from '@prisma/client';
import { NotificationsService } from '../../../../notifications/notifications.service.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { tellAuthorOfRemoval } from '../../../utils/tell-author-of-removal.js';
import { EndLiveStreamUseCase } from './end-live-stream.use-case.js';
import { LogAdminActionUseCase } from './log-admin-action.use-case.js';

/**
 * Takes a live down, as its state asks for: one on air is ended, and the
 * recording of one that is over leaves its host's Profile and archive. The
 * recording is kept, for staff only, as that of any live staff ended. The
 * host is told; asked again, nothing more is done.
 */
@Injectable()
export class RemoveLiveUseCase {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(EndLiveStreamUseCase)
    private readonly endLive: EndLiveStreamUseCase,
    @Inject(LogAdminActionUseCase)
    private readonly logAdminAction: LogAdminActionUseCase,
    @Inject(NotificationsService)
    private readonly notifications: NotificationsService,
  ) {}

  async execute(adminId: string, streamId: string) {
    const live = await this.prisma.liveStream.findUnique({
      where: { id: streamId },
      select: { hostId: true, status: true },
    });
    if (!live) throw new NotFoundException('Live stream not found');

    if (live.status === 'LIVE') {
      await this.endLive.execute(adminId, streamId);
    } else {
      const { count } = await this.prisma.liveStream.updateMany({
        where: { id: streamId, endedByStaff: false },
        data: { endedByStaff: true, publishedAt: null },
      });
      if (count === 0) return { success: true };
      await this.logAdminAction.execute(
        adminId,
        AdminAction.CONTENT_REMOVED,
        'live_stream',
        streamId,
      );
    }
    await tellAuthorOfRemoval((notice) => this.notifications.create(notice), {
      kind: 'LIVE',
      id: streamId,
      authorProfileId: live.hostId,
    });
    return { success: true };
  }
}
