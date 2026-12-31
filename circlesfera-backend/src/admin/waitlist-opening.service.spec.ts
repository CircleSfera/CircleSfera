import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WaitlistOpeningService } from './waitlist-opening.service.js';

describe('WaitlistOpeningService', () => {
  const create = vi.fn();
  const inviter = {
    sends: true,
    isOpen: vi.fn(),
    waiting: vi.fn(),
    tellNext: vi.fn(),
  };
  const service = new WaitlistOpeningService(
    { adminAuditLog: { create } } as never,
    inviter as never,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    inviter.sends = true;
    inviter.isOpen.mockResolvedValue(true);
    inviter.waiting.mockResolvedValue(4);
    inviter.tellNext.mockResolvedValue({ told: 2, failed: false });
  });

  it('says how many wait', async () => {
    expect(await service.state()).toEqual({ open: true, waiting: 4 });
  });

  it('tells as many as asked for, and the log says how many, not who', async () => {
    expect(await service.tellNext('admin-1', 50)).toEqual({
      told: 2,
      failed: false,
      waiting: 4,
    });
    expect(inviter.tellNext).toHaveBeenCalledWith(50, true);
    expect(create.mock.lastCall?.[0].data).toEqual({
      adminId: 'admin-1',
      action: 'WAITLIST_TOLD_OPEN',
      targetType: 'waitlist',
      targetId: 'GLOBAL',
      details: 'Told: 2',
    });
  });

  it('records those already written to when it had to stop, as invited while sign-ups are closed', async () => {
    inviter.isOpen.mockResolvedValue(false);
    inviter.tellNext.mockResolvedValue({ told: 1, failed: true });
    expect(await service.tellNext('admin-1', 50)).toMatchObject({
      told: 1,
      failed: true,
    });
    expect(create.mock.lastCall?.[0].data).toMatchObject({
      details: 'Invited: 1',
    });
  });

  it('records nothing when nobody was told', async () => {
    inviter.tellNext.mockResolvedValue({ told: 0, failed: false });
    await service.tellNext('admin-1', 50);
    expect(create).not.toHaveBeenCalled();
  });

  it('says that emails are not being sent', async () => {
    inviter.sends = false;
    await expect(service.tellNext('admin-1', 50)).rejects.toMatchObject({
      errorCode: 'EMAIL_SENDING_OFF',
      status: 409,
    });
    expect(inviter.tellNext).not.toHaveBeenCalled();
  });

  it('says how many were told even when the record cannot be written', async () => {
    const logged = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    create.mockRejectedValueOnce(new Error('no log'));
    try {
      expect(await service.tellNext('admin-1', 50)).toMatchObject({ told: 2 });
      expect(logged).toHaveBeenCalledTimes(1);
    } finally {
      logged.mockRestore();
    }
  });
});
