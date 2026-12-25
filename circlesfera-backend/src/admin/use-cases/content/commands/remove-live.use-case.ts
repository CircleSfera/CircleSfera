import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AdminAction } from '@prisma/client';
import { isRemoved } from '../../../../common/policies/removed-content.policy.js';
import { NotificationsService } from '../../../../notifications/notifications.service.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { tellAuthorOfRemoval } from '../../../utils/tell-author-of-removal.js';
import { DeletePostUseCase } from './delete-post.use-case.js';
import { EndLiveStreamUseCase } from './end-live-stream.use-case.js';
import { LogAdminActionUseCase } from './log-admin-action.use-case.js';

/**
 * Takes a live down, as its state asks for: one on air is ended, the
 * recording of one that is over leaves its host's archive, and the post it was
 * shared as is removed as any other. The recording is kept, for staff only, as
 * that of any live staff ended. The host is told once: asked again, only what
 * was left undone is done.
 */
@Injectable()
export class RemoveLiveUseCase {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(EndLiveStreamUseCase)
    private readonly endLive: EndLiveStreamUseCase,
    @Inject(DeletePostUseCase)
    private readonly deletePost: DeletePostUseCase,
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
    }
    // Also after ending it: its host may have ended it a moment before, and
    // then it was not ended by staff.
    await this.prisma.liveStream.updateMany({
      where: { id: streamId, endedByStaff: false },
      data: { endedByStaff: true, takenDownAt: new Date() },
    });
    // Read once nothing more can be shared: a post made just before counts.
    const shared = await this.prisma.liveStream.findUnique({
      where: { id: streamId },
      select: { post: { select: { id: true, moderationStatus: true } } },
    });
    if (shared?.post) {
      if (!isRemoved(shared.post)) {
        await this.deletePost.execute(adminId, shared.post.id);
      }
      return { success: true };
    }

    const told = await this.prisma.notification.findFirst({
      where: {
        recipientId: live.hostId,
        targetType: 'live_removed',
        targetId: streamId,
      },
      select: { id: true },
    });
    if (told) return { success: true };
    await this.logAdminAction.execute(
      adminId,
      AdminAction.CONTENT_REMOVED,
      'live_stream',
      streamId,
    );
    await tellAuthorOfRemoval((notice) => this.notifications.create(notice), {
      kind: 'LIVE',
      id: streamId,
      authorProfileId: live.hostId,
    });
    return { success: true };
  }
}
