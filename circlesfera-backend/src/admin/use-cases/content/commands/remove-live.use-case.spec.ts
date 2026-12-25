import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationsService } from '../../../../notifications/notifications.service.js';
import type { PrismaService } from '../../../../prisma/prisma.service.js';
import type { EndLiveStreamUseCase } from './end-live-stream.use-case.js';
import type { LogAdminActionUseCase } from './log-admin-action.use-case.js';
import { RemoveLiveUseCase } from './remove-live.use-case.js';

describe('RemoveLiveUseCase', () => {
  const prisma = { liveStream: { findUnique: vi.fn(), updateMany: vi.fn() } };
  const endLive = { execute: vi.fn() };
  const log = { execute: vi.fn() };
  const notifications = { create: vi.fn() };
  const useCase = new RemoveLiveUseCase(
    prisma as unknown as PrismaService,
    endLive as unknown as EndLiveStreamUseCase,
    log as unknown as LogAdminActionUseCase,
    notifications as unknown as NotificationsService,
  );
  const told = expect.objectContaining({
    recipientId: 'host',
    targetType: 'live_removed',
    targetId: 'live-1',
    notice: expect.objectContaining({ contentType: 'LIVE', status: 'removed' }),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.liveStream.updateMany.mockResolvedValue({ count: 1 });
  });

  it('takes the recording of one that is over from its host, keeps it for staff and tells the host', async () => {
    prisma.liveStream.findUnique.mockResolvedValue({
      hostId: 'host',
      status: 'ENDED',
    });
    await useCase.execute('admin-1', 'live-1');
    expect(prisma.liveStream.updateMany).toHaveBeenCalledWith({
      where: { id: 'live-1', endedByStaff: false },
      data: { endedByStaff: true, publishedAt: null },
    });
    expect(endLive.execute).not.toHaveBeenCalled();
    expect(log.execute).toHaveBeenCalledWith(
      'admin-1',
      'CONTENT_REMOVED',
      'live_stream',
      'live-1',
    );
    expect(notifications.create.mock.calls).toEqual([[told]]);

    // Asked again: nothing more is done nor said.
    prisma.liveStream.updateMany.mockResolvedValue({ count: 0 });
    await useCase.execute('admin-1', 'live-1');
    expect(log.execute).toHaveBeenCalledTimes(1);
    expect(notifications.create).toHaveBeenCalledTimes(1);
  });

  it('ends one on air, and tells the host', async () => {
    prisma.liveStream.findUnique.mockResolvedValue({
      hostId: 'host',
      status: 'LIVE',
    });
    await useCase.execute('admin-1', 'live-1');
    expect(endLive.execute).toHaveBeenCalledWith('admin-1', 'live-1');
    expect(prisma.liveStream.updateMany).not.toHaveBeenCalled();
    expect(notifications.create.mock.calls).toEqual([[told]]);
  });

  it('refuses one that does not exist', async () => {
    prisma.liveStream.findUnique.mockResolvedValue(null);
    await expect(useCase.execute('admin-1', 'live-1')).rejects.toThrow(
      NotFoundException,
    );
  });
});
