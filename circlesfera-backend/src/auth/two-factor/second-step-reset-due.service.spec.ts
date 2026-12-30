import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DUE_RESETS_PER_RUN,
  SecondStepResetDueService,
} from './second-step-reset-due.service.js';

const NOW = new Date('2027-03-04T10:00:00.000Z');
const DUE = { id: 'reset-1', signInId: 'sign-in-1' };

describe('SecondStepResetDueService', () => {
  let service: SecondStepResetDueService;
  const tx = {
    $queryRaw: vi.fn(),
    signIn: { findUnique: vi.fn(), update: vi.fn() },
    adminIdentity: { count: vi.fn() },
    secondStepReset: { updateMany: vi.fn() },
    recoveryCode: { deleteMany: vi.fn() },
    refreshToken: { findMany: vi.fn(), deleteMany: vi.fn() },
    adminAuditLog: { create: vi.fn() },
  };
  const prisma = {
    $transaction: vi.fn(),
    secondStepReset: { updateMany: vi.fn(), findMany: vi.fn() },
  };
  const mail = { to: 'own@example.com', subject: 's', html: 'h' };
  const email = { secondStepResetDoneMail: vi.fn(() => mail) };
  const outbox = { enqueue: vi.fn(), triggerImmediatePublish: vi.fn() };
  let logged: ReturnType<typeof vi.spyOn>;

  const signIn = (over: object = {}) => ({
    id: 'sign-in-1',
    userId: 'u-1',
    email: 'own@example.com',
    isTwoFactorEnabled: true,
    passwordResetRequiredAt: null,
    profiles: [{ id: 'p-1', isAccountBanned: false, suspendedUntil: null }],
    user: {
      locale: 'es',
      isActive: true,
      isRootBanned: false,
      deactivatedAt: null,
      deletedAt: null,
      scheduledDeletionAt: null,
    },
    ...over,
  });
  const nothingTakenOff = () => {
    expect(tx.signIn.update).not.toHaveBeenCalled();
    expect(tx.recoveryCode.deleteMany).not.toHaveBeenCalled();
    expect(tx.refreshToken.deleteMany).not.toHaveBeenCalled();
    expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
    expect(outbox.enqueue).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    vi.clearAllMocks();
    logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    prisma.$transaction.mockImplementation(async (run) => run(tx));
    prisma.secondStepReset.updateMany.mockResolvedValue({ count: 0 });
    prisma.secondStepReset.findMany.mockResolvedValue([DUE]);
    tx.signIn.findUnique.mockResolvedValue(signIn());
    tx.adminIdentity.count.mockResolvedValue(0);
    tx.secondStepReset.updateMany.mockResolvedValue({ count: 1 });
    tx.refreshToken.findMany.mockResolvedValue([]);
    tx.refreshToken.deleteMany.mockResolvedValue({ count: 0 });
    service = new SecondStepResetDueService(
      prisma as never,
      email as never,
      outbox as never,
    );
    return () => vi.restoreAllMocks();
  });

  it('reads only those whose wait is over, oldest first, and ends those nobody confirmed', async () => {
    prisma.secondStepReset.findMany.mockResolvedValue([]);
    await service.run(NOW);

    expect(prisma.secondStepReset.updateMany.mock.calls).toEqual([
      [
        {
          where: { state: 'UNCONFIRMED', confirmBy: { lte: NOW } },
          data: {
            state: 'EXPIRED',
            endedAt: NOW,
            endedBy: null,
            tokenHash: null,
          },
        },
      ],
    ]);
    expect(prisma.secondStepReset.findMany).toHaveBeenCalledWith({
      where: { state: 'WAITING', endsAt: { lte: NOW } },
      orderBy: { endsAt: 'asc' },
      take: DUE_RESETS_PER_RUN,
      select: { id: true, signInId: true },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(outbox.triggerImmediatePublish).not.toHaveBeenCalled();
  });

  it('takes off the second step, its codes and the sessions of that sign-in, in one transaction', async () => {
    await service.run(NOW);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.secondStepReset.updateMany.mock.calls).toEqual([
      [
        {
          where: { id: 'reset-1', state: 'WAITING', endsAt: { lte: NOW } },
          data: {
            state: 'DONE',
            endedAt: NOW,
            endedBy: null,
            tokenHash: null,
          },
        },
      ],
    ]);
    expect(tx.signIn.update.mock.calls).toEqual([
      [
        {
          where: { id: 'sign-in-1' },
          data: { isTwoFactorEnabled: false, twoFactorSecret: null },
        },
      ],
    ]);
    expect(tx.recoveryCode.deleteMany.mock.calls).toEqual([
      [{ where: { signInId: 'sign-in-1' } }],
    ]);
    expect(tx.refreshToken.deleteMany.mock.calls).toEqual([
      [
        {
          where: {
            userId: 'u-1',
            OR: [{ signInId: 'sign-in-1' }, { signInId: null }],
          },
        },
      ],
    ]);
    // The sign-in is held before anything else is read or written.
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.signIn.findUnique.mock.invocationCallOrder[0],
    );
  });

  it('writes it in the audit log, by nobody of the staff, and keeps the email with it', async () => {
    await service.run(NOW);

    expect(tx.adminAuditLog.create.mock.calls).toEqual([
      [
        {
          data: {
            action: 'SECOND_STEP_RESET_DONE',
            targetType: 'USER',
            targetId: 'u-1',
            details: '{"signInId":"sign-in-1"}',
          },
        },
      ],
    ]);
    expect(email.secondStepResetDoneMail).toHaveBeenCalledWith(
      'own@example.com',
      'es',
    );
    expect(outbox.enqueue.mock.calls).toEqual([
      [
        tx,
        {
          queueName: 'email-processing',
          eventName: 'send-transactional-email',
          payload: mail,
          options: { jobId: 'second-step-reset-reset-1' },
        },
      ],
    ]);
    expect(outbox.triggerImmediatePublish).toHaveBeenCalledTimes(1);
  });

  it('takes nothing off when another server did it, or something stopped it', async () => {
    tx.secondStepReset.updateMany.mockResolvedValue({ count: 0 });

    await service.run(NOW);
    nothingTakenOff();
  });

  it('takes nothing off when the sign-in is gone', async () => {
    tx.signIn.findUnique.mockResolvedValue(null);

    await service.run(NOW);
    expect(tx.secondStepReset.updateMany).not.toHaveBeenCalled();
    nothingTakenOff();
  });

  it.each([
    ['its account was sanctioned', { profiles: [] }, 0],
    ['it was turned off already', { isTwoFactorEnabled: false }, 0],
    ['its person has staff access now', {}, 1],
  ])('ends it without taking anything off when %s', async (_, over, staff) => {
    tx.signIn.findUnique.mockResolvedValue(signIn(over));
    tx.adminIdentity.count.mockResolvedValue(staff);

    await service.run(NOW);

    expect(tx.secondStepReset.updateMany).toHaveBeenCalledWith({
      where: { id: 'reset-1', state: 'WAITING', endsAt: { lte: NOW } },
      data: {
        state: 'STOPPED',
        endedAt: NOW,
        endedBy: 'NOT_ALLOWED',
        tokenHash: null,
      },
    });
    nothingTakenOff();
  });

  it('leaves one that fails for the next run, says so without what it was writing, and goes on', async () => {
    prisma.secondStepReset.findMany.mockResolvedValue([
      DUE,
      { id: 'reset-2', signInId: 'sign-in-2' },
      { id: 'reset-3', signInId: 'sign-in-3' },
    ]);
    prisma.$transaction
      .mockRejectedValueOnce(new TypeError('own@example.com'))
      .mockRejectedValueOnce('down');

    await service.run(NOW);

    expect(logged.mock.calls).toEqual([
      ['Second step reset reset-1 was not carried out: TypeError'],
      ['Second step reset reset-2 was not carried out: unknown error'],
    ]);
    expect(tx.signIn.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'sign-in-3' } }),
    );
  });

  it('does not stop the server when the database cannot be read', async () => {
    prisma.secondStepReset.findMany.mockRejectedValue(new Error('down'));

    await expect(service.run()).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalledTimes(1);
  });
});
