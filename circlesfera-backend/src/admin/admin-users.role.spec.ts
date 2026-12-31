import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminAccountStateService } from './admin-account-state.service.js';
import { adminUserServices } from './testing/admin-user-services.js';

// The role of an account gives no staff access: the change of role cannot
// make an operator, and does not touch the operators there are.
describe('AdminAccountStateService: account role', () => {
  const prisma = {
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    adminIdentity: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    adminAuditLog: { create: vi.fn().mockResolvedValue({}) },
    profile: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const cache = { del: vi.fn().mockResolvedValue(undefined) };
  let service: AdminAccountStateService;

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1' });
    prisma.user.update.mockResolvedValue({ id: 'user-1', role: 'USER' });
    service = adminUserServices({ prisma, cache }).accountState;
  });

  it.each(['ADMIN', 'MODERATOR', 'SUPPORT', 'FINANCE', 'SUPER_ADMIN', ''])(
    'refuses the role %j and changes nothing',
    async (role) => {
      await expect(
        service.updateUserRole('admin-1', 'user-1', role),
      ).rejects.toMatchObject({
        errorCode: 'STAFF_ACCESS_FROM_OPERATORS',
        status: 400,
      });

      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(prisma.adminIdentity.create).not.toHaveBeenCalled();
      expect(prisma.adminIdentity.update).not.toHaveBeenCalled();
      expect(prisma.adminIdentity.updateMany).not.toHaveBeenCalled();
    },
  );

  it('returns an account to the plain role without touching any operator', async () => {
    await service.updateUserRole('admin-1', 'user-1', 'USER');

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { role: 'USER' },
    });
    expect(prisma.adminIdentity.create).not.toHaveBeenCalled();
    expect(prisma.adminIdentity.update).not.toHaveBeenCalled();
    expect(prisma.adminIdentity.updateMany).not.toHaveBeenCalled();
  });

  it('says so when the account does not exist', async () => {
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      service.updateUserRole('admin-1', 'missing', 'USER'),
    ).rejects.toMatchObject({ errorCode: 'USER_NOT_FOUND', status: 404 });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});
