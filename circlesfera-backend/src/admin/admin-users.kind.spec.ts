import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminAccountStateService } from './admin-account-state.service.js';
import { adminUserServices } from './testing/admin-user-services.js';

// Staff change the kind of a Profile: its company verification ends or stands
// again with it.
describe('AdminAccountStateService: the kind of a Profile', () => {
  const prisma = {
    user: { findUnique: vi.fn(), update: vi.fn() },
    profile: { update: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    profileMember: { updateMany: vi.fn() },
    companyVerification: { updateMany: vi.fn() },
    adminAuditLog: { create: vi.fn() },
  };
  let service: AdminAccountStateService;

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.user.findUnique.mockResolvedValue({
      id: 'u-1',
      profiles: [{ id: 'p-1' }],
    });
    prisma.user.update.mockResolvedValue({ id: 'u-1' });
    prisma.profile.findUnique.mockResolvedValue(null);
    prisma.profile.findMany.mockResolvedValue([]);
    prisma.companyVerification.updateMany.mockResolvedValue({ count: 0 });
    service = adminUserServices({
      prisma,
      cache: { del: vi.fn() },
    }).accountState;
  });

  it('ends the verification of that Profile, or takes the end back', async () => {
    await service.updateUserStatus('admin-1', 'u-1', {
      accountType: 'PERSONAL',
    });

    const [[end], [resume]] = prisma.companyVerification.updateMany.mock.calls;
    expect(end).toMatchObject({
      where: { profileId: 'p-1', status: 'APPROVED', endedAt: null },
      data: { endedAt: expect.any(Date) },
    });
    expect(resume).toMatchObject({
      where: { profile: { is: { id: 'p-1', accountType: 'BUSINESS' } } },
      data: { endedAt: null },
    });
  });

  it('a failure of that leaves the rest of the change done and recorded', async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    prisma.companyVerification.updateMany.mockRejectedValue(new Error('db'));

    await expect(
      service.updateUserStatus('admin-1', 'u-1', {
        accountType: 'PERSONAL',
        isActive: false,
      }),
    ).resolves.toEqual({ id: 'u-1' });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { isActive: false },
    });
    expect(prisma.adminAuditLog.create).toHaveBeenCalled();
  });
});
