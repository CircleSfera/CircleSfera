import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminUsersService } from './admin-users.service.js';

// What the team does with the Waitlist from the panel.
describe('AdminUsersService: the Waitlist', () => {
  const prisma = {
    waitlist: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    adminAuditLog: { create: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn((act: (tx: unknown) => unknown) => act(prisma)),
  };
  const none = {} as never;
  const service = new AdminUsersService(
    prisma as never,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
  );
  const logged = () => prisma.adminAuditLog.create.mock.lastCall?.[0].data;

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.waitlist.findFirst.mockResolvedValue(null);
    prisma.$queryRaw.mockResolvedValue([{ email: 'ana@example.com' }]);
    prisma.waitlist.create.mockResolvedValue({ id: 'w-1' });
    prisma.waitlist.update.mockResolvedValue({ id: 'w-1' });
  });

  it('adds an email in its one form, and does not copy it to the log', async () => {
    await service.createWaitlist('admin-1', {
      email: 'Ana@Example.com',
      name: 'Ana',
    });
    expect(prisma.waitlist.create).toHaveBeenCalledWith({
      data: { email: 'ana@example.com', name: 'Ana' },
    });
    expect(logged()).toMatchObject({
      action: 'UPDATE_WAITLIST',
      targetType: 'waitlist',
      targetId: 'w-1',
      details: 'Created',
    });
  });

  it('does not add an email that is there, in whatever case', async () => {
    prisma.waitlist.findFirst.mockResolvedValue({ id: 'w-0' });
    await expect(
      service.createWaitlist('admin-1', { email: 'Ana@Example.com' }),
    ).rejects.toMatchObject({
      errorCode: 'EMAIL_ALREADY_ON_WAITLIST',
      status: 400,
    });
    expect(prisma.waitlist.create).not.toHaveBeenCalled();
  });

  it('does not give an entry the email of another, in whatever case', async () => {
    prisma.waitlist.findFirst.mockResolvedValue({ id: 'w-0' });
    await expect(
      service.updateWaitlist('admin-1', 'w-1', { email: 'Ana@Example.com' }),
    ).rejects.toMatchObject({
      errorCode: 'EMAIL_ALREADY_ON_WAITLIST',
      status: 400,
    });
    expect(prisma.waitlist.findFirst).toHaveBeenCalledWith({
      where: {
        email: { in: ['ana@example.com'], mode: 'insensitive' },
        id: { not: 'w-1' },
      },
      select: { id: true },
    });
    expect(prisma.waitlist.update).not.toHaveBeenCalled();
  });

  it('says that an entry somebody took off is not there, and logs nothing', async () => {
    const gone = Object.assign(new Error('no row'), { code: 'P2025' });
    prisma.waitlist.update.mockRejectedValue(gone);
    prisma.waitlist.delete.mockRejectedValue(gone);
    for (const act of [
      () => service.updateWaitlist('admin-1', 'w-1', { name: 'Ana' }),
      () => service.deleteWaitlist('admin-1', 'w-1'),
    ]) {
      await expect(act()).rejects.toMatchObject({
        errorCode: 'WAITLIST_ENTRY_NOT_FOUND',
        status: 404,
      });
    }
    expect(prisma.adminAuditLog.create).not.toHaveBeenCalled();
  });

  it('takes an entry off, and logs it in the same step', async () => {
    const tx = {
      waitlist: { delete: vi.fn().mockResolvedValue({ id: 'w-1' }) },
      adminAuditLog: { create: vi.fn() },
    };
    prisma.$transaction.mockImplementationOnce((act) => act(tx));
    await expect(service.deleteWaitlist('admin-1', 'w-1')).resolves.toEqual({
      id: 'w-1',
    });
    expect(tx.waitlist.delete).toHaveBeenCalledWith({ where: { id: 'w-1' } });
    expect(tx.adminAuditLog.create).toHaveBeenCalledWith({
      data: {
        adminId: 'admin-1',
        action: 'DELETE_WAITLIST',
        targetType: 'waitlist',
        targetId: 'w-1',
      },
    });
  });

  it('changes an entry, and the log says what changed without its content', async () => {
    await service.updateWaitlist('admin-1', 'w-1', {
      email: 'Eva@Example.com',
      name: 'Eva',
    });
    expect(prisma.waitlist.update).toHaveBeenCalledWith({
      where: { id: 'w-1' },
      // The new address is still to be told of the opening.
      data: { email: 'eva@example.com', name: 'Eva', toldOpenAt: null },
    });
    // The address it is compared with is held until the new one is written.
    expect(prisma.$queryRaw.mock.lastCall?.[0].join('')).toContain(
      'FOR UPDATE',
    );
    expect(logged().details).toBe('Changed: email, name');

    // The panel sends the email also when only the name changes.
    await service.updateWaitlist('admin-1', 'w-1', {
      email: 'ana@example.com',
      name: 'Ana',
    });
    expect(prisma.waitlist.update).toHaveBeenLastCalledWith({
      where: { id: 'w-1' },
      data: { email: 'ana@example.com', name: 'Ana' },
    });

    await service.updateWaitlist('admin-1', 'w-1', { status: 'REGISTERED' });
    expect(prisma.waitlist.update).toHaveBeenLastCalledWith({
      where: { id: 'w-1' },
      data: { status: 'REGISTERED' },
    });
  });
});
