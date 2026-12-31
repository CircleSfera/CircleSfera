import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { AdminAction } from '@prisma/client';
import { AppException } from '../../../../common/errors/app.exception.js';
import { isRemoved } from '../../../../common/policies/removed-content.policy.js';
import { NotificationsService } from '../../../../notifications/notifications.service.js';
import { REMOVAL_TARGET_TYPES } from '../../../../notifications/removal-notice.js';
import { PrismaService } from '../../../../prisma/prisma.service.js';
import { tellAuthorOfRemoval } from '../../../utils/tell-author-of-removal.js';
import { DeletePostUseCase } from './delete-post.use-case.js';
import { EndLiveStreamUseCase } from './end-live-stream.use-case.js';
import { LogAdminActionUseCase } from './log-admin-action.use-case.js';

// The class of the locks that take down one live at a time; the second key is
// the hash of the live's id, so different lives do not wait for each other.
const REMOVAL_LOCK = 7_340_013;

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
    if (!live) {
      throw AppException.NotFound(
        ErrorCode.STREAM_NOT_FOUND,
        'Live stream not found',
      );
    }

    if (live.status === 'LIVE') {
      await this.endLive.execute(adminId, streamId);
    }
    // Also after ending it: its host may have ended it a moment before, and
    // then it was not ended by staff.
    await this.prisma.liveStream.updateMany({
      where: { id: streamId, endedByStaff: false },
      data: { endedByStaff: true, takenDownAt: new Date() },
    });
    // One removal of a live at a time: a second one waits here, and then finds
    // the host already told. No row is held: its post is changed meanwhile by
    // another connection, which whoever waits for the row could be holding.
    await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${REMOVAL_LOCK}::int4, hashtext(${streamId}::text))`;
        await this.settle(adminId, streamId, live.hostId);
      },
      { timeout: 30_000, maxWait: 10_000 },
    );
    return { success: true };
  }

  // What is left of a removal once the live is kept for staff: its post, the
  // audit log and telling the host.
  private async settle(adminId: string, streamId: string, hostId: string) {
    // Read once nothing more can be shared: a post made just before counts.
    const shared = await this.prisma.liveStream.findUnique({
      where: { id: streamId },
      select: { post: { select: { id: true, moderationStatus: true } } },
    });
    const post = shared?.post;
    if (post && !isRemoved(post)) {
      await this.deletePost.execute(adminId, post.id);
      return;
    }

    const removed = post
      ? ({ kind: 'POST', id: post.id } as const)
      : ({ kind: 'LIVE', id: streamId } as const);
    const told = await this.prisma.notification.findFirst({
      where: {
        recipientId: hostId,
        targetType: REMOVAL_TARGET_TYPES[removed.kind],
        targetId: removed.id,
      },
      select: { id: true },
    });
    if (told) return;
    // The removal of a post is in the log already.
    if (!post) {
      await this.logAdminAction.execute(
        adminId,
        AdminAction.CONTENT_REMOVED,
        'live_stream',
        streamId,
      );
    }
    await tellAuthorOfRemoval((notice) => this.notifications.create(notice), {
      ...removed,
      authorProfileId: hostId,
    });
  }
}
