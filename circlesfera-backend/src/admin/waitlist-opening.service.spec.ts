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

  const TOLD_AT = new Date('2026-05-01T10:00:00Z');
  // What the reads answer, in turn: those to tell, then how many are left.
  const reads = vi.fn();
  // The mark of one, which answers when it was made, or nothing.
  const marks = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    reads.mockReset();
    marks.mockReset().mockResolvedValue([{ toldOpenAt: TOLD_AT }]);
    prisma.$queryRaw.mockImplementation((sql: string[], ...values) =>
      sql.join('').includes('UPDATE') ? marks(...values) : reads(...values),
    );
    settings.isEnabled.mockResolvedValue(true);
    prisma.waitlist.updateMany.mockResolvedValue({ count: 1 });
    emails.sendWaitlistOpenEmail.mockResolvedValue(undefined);
  });

  it('says how many wait', async () => {
    reads.mockResolvedValue([{ count: 3 }]);
    expect(await service.state()).toEqual({ open: true, waiting: 3 });
  });

  it('invites them before everyone while sign-ups are closed', async () => {
    settings.isEnabled.mockResolvedValue(false);
    reads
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
      reads.mockResolvedValueOnce([]).mockResolvedValueOnce([{ count: 0 }]);
      await service.tellNext('admin-1', asked);
      limits.push(reads.mock.calls.at(-2)?.at(-1));
    }
    expect(limits).toEqual([10, TOLD_AT_ONCE]);
  });

  it('marks nobody as told while emails do not leave', async () => {
    emails.sends = false;
    try {
      await expect(service.tellNext('admin-1', 50)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(marks).not.toHaveBeenCalled();
    } finally {
      emails.sends = true;
    }
  });

  it('writes to each in their language, and the log says how many, not who', async () => {
    reads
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
    reads
      .mockResolvedValueOnce([person('ana')])
      .mockResolvedValueOnce([{ count: 0 }]);
    marks.mockResolvedValue([]);
    expect(await service.tellNext('admin-1', 50)).toMatchObject({ told: 0 });
    // Nor to an address that changed since it was read.
    expect(marks.mock.lastCall?.slice(0, 2)).toEqual([
      'ana',
      'ana@example.com',
    ]);
    expect(emails.sendWaitlistOpenEmail).not.toHaveBeenCalled();
    expect(prisma.adminAuditLog.create).not.toHaveBeenCalled();
  });

  it('stops where an email cannot be queued, and leaves that one to be told', async () => {
    reads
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
      // Its own mark, not a later one.
      where: { id: 'eva', email: 'eva@example.com', toldOpenAt: TOLD_AT },
      data: { toldOpenAt: null },
    });
    expect(emails.sendWaitlistOpenEmail).toHaveBeenCalledTimes(2);
  });

  it('records those already written to when the database stops answering', async () => {
    reads.mockResolvedValueOnce([person('ana'), person('eva')]);
    marks
      .mockResolvedValueOnce([{ toldOpenAt: TOLD_AT }])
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
    reads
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
