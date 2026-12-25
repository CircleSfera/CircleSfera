import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationsService } from '../../../../notifications/notifications.service.js';
import type { PrismaService } from '../../../../prisma/prisma.service.js';
import type { DeletePostUseCase } from './delete-post.use-case.js';
import type { EndLiveStreamUseCase } from './end-live-stream.use-case.js';
import type { LogAdminActionUseCase } from './log-admin-action.use-case.js';
import { RemoveLiveUseCase } from './remove-live.use-case.js';

describe('RemoveLiveUseCase', () => {
  const prisma = {
    liveStream: { findUnique: vi.fn(), updateMany: vi.fn() },
    notification: { findFirst: vi.fn() },
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
  };
  const endLive = { execute: vi.fn() };
  const deletePost = { execute: vi.fn() };
  const log = { execute: vi.fn() };
  const notifications = { create: vi.fn() };
  const useCase = new RemoveLiveUseCase(
    prisma as unknown as PrismaService,
    endLive as unknown as EndLiveStreamUseCase,
    deletePost as unknown as DeletePostUseCase,
    log as unknown as LogAdminActionUseCase,
    notifications as unknown as NotificationsService,
  );
  const told = expect.objectContaining({
    recipientId: 'host',
    targetType: 'live_removed',
    targetId: 'live-1',
    notice: expect.objectContaining({ contentType: 'LIVE', status: 'removed' }),
  });
  // As it is read first, and the post it was shared as, read after.
  const live = (status: string, post: object | null = null) =>
    prisma.liveStream.findUnique
      .mockReset()
      .mockResolvedValueOnce({ hostId: 'host', status })
      .mockResolvedValueOnce({ post });
  const keptForStaff = {
    where: { id: 'live-1', endedByStaff: false },
    data: { endedByStaff: true, takenDownAt: expect.any(Date) },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.liveStream.updateMany.mockResolvedValue({ count: 1 });
    prisma.notification.findFirst.mockResolvedValue(null);
    prisma.$transaction.mockImplementation((run) => run(prisma));
  });

  it('takes the recording of one that is over from its host, keeps it for staff and tells the host once', async () => {
    live('ENDED');
    await useCase.execute('admin-1', 'live-1');
    expect(prisma.liveStream.updateMany).toHaveBeenCalledWith(keptForStaff);
    expect(endLive.execute).not.toHaveBeenCalled();
    expect(log.execute).toHaveBeenCalledWith(
      'admin-1',
      'CONTENT_REMOVED',
      'live_stream',
      'live-1',
    );
    expect(notifications.create.mock.calls).toEqual([[told]]);

    // Asked again: nothing more is done nor said.
    live('ENDED');
    prisma.notification.findFirst.mockResolvedValue({ id: 'n' });
    await useCase.execute('admin-1', 'live-1');
    expect(log.execute).toHaveBeenCalledTimes(1);
    expect(notifications.create).toHaveBeenCalledTimes(1);
  });

  it('tells the host when a try before this one stopped halfway', async () => {
    live('ENDED');
    prisma.liveStream.updateMany.mockResolvedValue({ count: 0 });
    await useCase.execute('admin-1', 'live-1');
    expect(notifications.create.mock.calls).toEqual([[told]]);
  });

  it('ends one on air, and keeps its recording even if its host ended it a moment before', async () => {
    live('LIVE');
    await useCase.execute('admin-1', 'live-1');
    expect(endLive.execute).toHaveBeenCalledWith('admin-1', 'live-1');
    expect(prisma.liveStream.updateMany).toHaveBeenCalledWith(keptForStaff);
    expect(notifications.create.mock.calls).toEqual([[told]]);
  });

  it('removes the post its recording was shared as, whose author is told as of any other', async () => {
    live('ENDED', { id: 'post-1', moderationStatus: 'VISIBLE' });
    await useCase.execute('admin-1', 'live-1');
    expect(deletePost.execute).toHaveBeenCalledWith('admin-1', 'post-1');
    expect(notifications.create).not.toHaveBeenCalled();

    live('ENDED', { id: 'post-1', moderationStatus: 'REMOVED' });
    prisma.notification.findFirst.mockResolvedValue({ id: 'n' });
    await useCase.execute('admin-1', 'live-1');
    expect(prisma.notification.findFirst.mock.calls[0][0].where).toEqual({
      recipientId: 'host',
      targetType: 'post_removed',
      targetId: 'post-1',
    });
    expect(deletePost.execute).toHaveBeenCalledTimes(1);
    expect(notifications.create).not.toHaveBeenCalled();
  });

  it('tells the host of a removed post whose notice was never written, without removing it again', async () => {
    live('ENDED', { id: 'post-1', moderationStatus: 'REMOVED' });
    await useCase.execute('admin-1', 'live-1');
    expect(deletePost.execute).not.toHaveBeenCalled();
    expect(log.execute).not.toHaveBeenCalled();
    expect(notifications.create.mock.calls).toEqual([
      [
        expect.objectContaining({
          recipientId: 'host',
          targetType: 'post_removed',
          targetId: 'post-1',
          postId: 'post-1',
        }),
      ],
    ]);
  });

  it('holds the live while it looks whether the host was told, so two at once tell them once', async () => {
    live('ENDED');
    await useCase.execute('admin-1', 'live-1');
    expect(prisma.$executeRaw.mock.calls[0][0].join('')).toContain(
      'pg_advisory_xact_lock',
    );
    expect(prisma.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.notification.findFirst.mock.invocationCallOrder[0],
    );
  });

  it('refuses one that does not exist', async () => {
    prisma.liveStream.findUnique.mockReset().mockResolvedValue(null);
    await expect(useCase.execute('admin-1', 'live-1')).rejects.toThrow(
      NotFoundException,
    );
  });
});
