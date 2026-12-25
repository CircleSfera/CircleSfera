import { ConflictException, Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TOLD_AT_ONCE,
  WaitlistOpeningService,
} from './waitlist-opening.service.js';

describe('WaitlistOpeningService', () => {
  const prisma = {
    $queryRaw: vi.fn(),
    waitlist: { updateMany: vi.fn() },
    adminAuditLog: { create: vi.fn() },
  };
  const emails = {
    sends: true,
    failingWhenUnqueued: vi.fn((act: () => Promise<unknown>) => act()),
    sendWaitlistOpenEmail: vi.fn(),
  };
  const settings = { isEnabled: vi.fn() };
  const service = new WaitlistOpeningService(
    prisma as never,
    emails as never,
    settings as never,
  );
  const person = (id: string, locale: string | null = 'en') => ({
    id,
    email: `${id}@example.com`,
    locale,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    settings.isEnabled.mockResolvedValue(true);
    prisma.waitlist.updateMany.mockResolvedValue({ count: 1 });
    emails.sendWaitlistOpenEmail.mockResolvedValue(undefined);
  });

  it('says how many wait', async () => {
    prisma.$queryRaw.mockResolvedValue([{ count: 3 }]);
    expect(await service.state()).toEqual({ open: true, waiting: 3 });
  });

  it('invites them before everyone while sign-ups are closed', async () => {
    settings.isEnabled.mockResolvedValue(false);
    prisma.$queryRaw
      .mockResolvedValueOnce([person('ana')])
      .mockResolvedValueOnce([{ count: 0 }]);
    expect(await service.tellNext('admin-1', 50)).toMatchObject({ told: 1 });
    expect(emails.sendWaitlistOpenEmail).toHaveBeenCalledWith(
      'ana@example.com',
      'en',
      true,
    );
    expect(prisma.adminAuditLog.create.mock.lastCall?.[0].data).toMatchObject({
      details: 'Invited: 1',
    });
  });

  it('reads as many as asked for, and never more than are told at a time', async () => {
    const limits: unknown[] = [];
    for (const asked of [10, 5_000]) {
      prisma.$queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ count: 0 }]);
      await service.tellNext('admin-1', asked);
      limits.push(prisma.$queryRaw.mock.calls.at(-2)?.at(-1));
    }
    expect(limits).toEqual([10, TOLD_AT_ONCE]);
  });

  it('marks nobody as told while emails do not leave', async () => {
    emails.sends = false;
    try {
      await expect(service.tellNext('admin-1', 50)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.waitlist.updateMany).not.toHaveBeenCalled();
    } finally {
      emails.sends = true;
    }
  });

  it('writes to each in their language, and the log says how many, not who', async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([person('ana'), person('eva', null)])
      .mockResolvedValueOnce([{ count: 0 }]);
    expect(await service.tellNext('admin-1', 50)).toEqual({
      told: 2,
      failed: false,
      waiting: 0,
    });
    expect(emails.sendWaitlistOpenEmail.mock.calls).toEqual([
      ['ana@example.com', 'en', false],
      ['eva@example.com', 'es', false],
    ]);
    expect(prisma.adminAuditLog.create.mock.lastCall?.[0].data).toEqual({
      adminId: 'admin-1',
      action: 'WAITLIST_TOLD_OPEN',
      targetType: 'waitlist',
      targetId: 'GLOBAL',
      details: 'Told: 2',
    });
  });

  it('does not write to one another member of staff told meanwhile', async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([person('ana')])
      .mockResolvedValueOnce([{ count: 0 }]);
    prisma.waitlist.updateMany.mockResolvedValue({ count: 0 });
    expect(await service.tellNext('admin-1', 50)).toMatchObject({ told: 0 });
    expect(prisma.waitlist.updateMany).toHaveBeenCalledWith({
      // Nor to an address that changed since it was read.
      where: { id: 'ana', email: 'ana@example.com', toldOpenAt: null },
      data: { toldOpenAt: expect.any(Date) },
    });
    expect(emails.sendWaitlistOpenEmail).not.toHaveBeenCalled();
    expect(prisma.adminAuditLog.create).not.toHaveBeenCalled();
  });

  it('stops where an email cannot be queued, and leaves that one to be told', async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([person('ana'), person('eva'), person('leo')])
      .mockResolvedValueOnce([{ count: 2 }]);
    emails.sendWaitlistOpenEmail
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('queue down'));
    expect(await service.tellNext('admin-1', 50)).toEqual({
      told: 1,
      failed: true,
      waiting: 2,
    });
    expect(prisma.waitlist.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'eva' },
      data: { toldOpenAt: null },
    });
    expect(emails.sendWaitlistOpenEmail).toHaveBeenCalledTimes(2);
  });

  it('records those already written to when the database stops answering', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([person('ana'), person('eva')]);
    prisma.waitlist.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(new Error('database down'));
    await expect(service.tellNext('admin-1', 50)).rejects.toThrow(
      'database down',
    );
    expect(prisma.adminAuditLog.create.mock.lastCall?.[0].data).toMatchObject({
      details: 'Told: 1',
    });
  });

  it('says how many were told even when the record cannot be written', async () => {
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    prisma.$queryRaw
      .mockResolvedValueOnce([person('ana')])
      .mockResolvedValueOnce([{ count: 4 }]);
    prisma.adminAuditLog.create.mockRejectedValueOnce(new Error('no log'));
    try {
      expect(await service.tellNext('admin-1', 50)).toEqual({
        told: 1,
        failed: false,
        waiting: 4,
      });
      expect(logged).toHaveBeenCalledTimes(1);
    } finally {
      logged.mockRestore();
    }
  });
});
