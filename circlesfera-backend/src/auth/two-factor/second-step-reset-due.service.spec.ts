import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getQueuePolicy,
  QUEUE_NAMES,
} from '../../common/constants/queue-policy.constants.js';
import type { SecondStepResetOutcome } from '../../email/account-emails.service.js';
import {
  OPEN_RESETS_PER_RUN,
  SecondStepResetDueService,
  TIME_TO_CONFIRM_AGAIN_MS,
  TOLD_WITHIN_MS,
} from './second-step-reset-due.service.js';

const NOW = new Date('2027-03-04T10:00:00.000Z');
const CONFIRMED = new Date('2027-03-01T10:00:00.000Z');
const DUE = {
  id: 'reset-1',
  signInId: 'sign-in-1',
  state: 'WAITING',
  confirmedAt: CONFIRMED,
  toldAt: CONFIRMED,
  emailLeftAt: CONFIRMED,
  endsAt: NOW,
};
const DUE_WHERE = {
  id: 'reset-1',
  state: 'WAITING',
  emailLeftAt: { not: null },
  endsAt: { lte: NOW },
};

describe('SecondStepResetDueService', () => {
  let service: SecondStepResetDueService;
  const tx = {
    $queryRaw: vi.fn(),
    signIn: { findUnique: vi.fn(), update: vi.fn() },
    adminIdentity: { count: vi.fn() },
    secondStepReset: { updateMany: vi.fn() },
    recoveryCode: { deleteMany: vi.fn() },
    passkey: { deleteMany: vi.fn() },
    refreshToken: { findMany: vi.fn(), deleteMany: vi.fn() },
    adminAuditLog: { create: vi.fn() },
  };
  const prisma = {
    $transaction: vi.fn(),
    secondStepReset: { updateMany: vi.fn(), findMany: vi.fn() },
  };
  const mail = { to: 'own@example.com', subject: 's', html: 'h' };
  const email = {
    secondStepResetOutcomeMail: vi.fn(() => mail),
    queuedEmailState: vi.fn(),
    dropQueuedEmail: vi.fn(),
  };
  const outbox = { enqueue: vi.fn(), triggerImmediatePublish: vi.fn() };
  let logged: ReturnType<typeof vi.spyOn>;

  const signIn = (over: object = {}) => ({
    id: 'sign-in-1',
    userId: 'u-1',
    email: 'own@example.com',
    isTwoFactorEnabled: true,
    passwordResetRequiredAt: null,
    passwordResetByEmailAt: null,
    profiles: [{ id: 'p-1', isAccountBanned: false, suspendedUntil: null }],
    user: {
      email: 'own@example.com',
      signIns: [{ email: 'own@example.com' }],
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
    expect(tx.passkey.deleteMany).not.toHaveBeenCalled();
    expect(tx.refreshToken.deleteMany).not.toHaveBeenCalled();
    expect(tx.adminAuditLog.create).not.toHaveBeenCalled();
  };
  // What a run reads: first those left half-way, then those that go on.
  const reads = (open: object[], unfinished: object[] = []) =>
    prisma.secondStepReset.findMany.mockImplementation(async ({ where }) =>
      where.toldAt === null ? unfinished : open,
    );
  const outcomeWritten = (step: SecondStepResetOutcome) => {
    expect(email.secondStepResetOutcomeMail.mock.calls).toEqual([
      ['own@example.com', 'es', step],
    ]);
    expect(outbox.enqueue.mock.calls).toEqual([
      [
        tx,
        {
          queueName: 'email-processing',
          eventName: 'send-transactional-email',
          payload: mail,
          options: { jobId: `second-step-reset-reset-1-${step}`, lifo: true },
        },
      ],
    ]);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    prisma.$transaction.mockImplementation(async (run) => run(tx));
    prisma.secondStepReset.updateMany.mockResolvedValue({ count: 0 });
    reads([DUE]);
    email.queuedEmailState.mockResolvedValue('left');
    email.dropQueuedEmail.mockResolvedValue(true);
    tx.signIn.findUnique.mockResolvedValue(signIn());
    tx.adminIdentity.count.mockResolvedValue(0);
    tx.secondStepReset.updateMany.mockResolvedValue({ count: 1 });
    tx.refreshToken.findMany.mockResolvedValue([]);
    tx.refreshToken.deleteMany.mockResolvedValue({ count: 0 });
    service = new SecondStepResetDueService(
      prisma as never,
      email as never,
      email as never,
      outbox as never,
    );
    return () => vi.restoreAllMocks();
  });

  it('looks first at those left half-way, then ends those out of time, and reads the rest', async () => {
    reads([]);
    await service.run(NOW);

    expect(prisma.secondStepReset.findMany.mock.calls[0][0]).toMatchObject({
      where: {
        state: 'WAITING',
        toldAt: null,
        confirmedAt: { lte: new Date('2027-03-04T09:50:00.000Z') },
      },
      take: OPEN_RESETS_PER_RUN,
    });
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
    expect(prisma.secondStepReset.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          OR: [
            { state: 'UNCONFIRMED' },
            {
              state: 'WAITING',
              toldAt: { not: null },
              OR: [{ emailLeftAt: null }, { endsAt: { lte: NOW } }],
            },
          ],
        },
        orderBy: [
          { confirmedAt: { sort: 'asc', nulls: 'last' } },
          { createdAt: 'asc' },
        ],
        take: OPEN_RESETS_PER_RUN,
      }),
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(outbox.triggerImmediatePublish).not.toHaveBeenCalled();
  });

  // Confirmed, its server gone before it wrote that its email was sent.
  const HALF_WAY = {
    ...DUE,
    confirmedAt: new Date(NOW.getTime() - 11 * 60 * 1000),
    confirmBy: new Date(NOW.getTime() + TIME_TO_CONFIRM_AGAIN_MS),
    toldAt: null,
    emailLeftAt: null,
    endsAt: null,
  };
  const HALF_WAY_JOB = `second-step-reset-reset-1-${HALF_WAY.confirmedAt.getTime()}`;

  it('gives back to be confirmed one whose email never got to the queue', async () => {
    reads([], [HALF_WAY]);
    email.queuedEmailState.mockResolvedValue('unknown');

    await service.run(NOW);

    expect(email.queuedEmailState.mock.calls).toEqual([[HALF_WAY_JOB]]);
    expect(prisma.secondStepReset.updateMany.mock.calls[0]).toEqual([
      {
        where: {
          id: 'reset-1',
          state: 'WAITING',
          confirmedAt: HALF_WAY.confirmedAt,
          toldAt: null,
        },
        data: { state: 'UNCONFIRMED', confirmedAt: null },
      },
    ]);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['left', HALF_WAY.confirmBy],
    ['waiting', HALF_WAY.confirmBy],
    ['givenUp', HALF_WAY.confirmBy],
    // There is hardly any time to confirm it again, or none.
    ['unknown', new Date(HALF_WAY.confirmBy.getTime() - 1)],
    ['unknown', NOW],
  ])(
    'ends one left half-way whose email is %s, and tells its person that it was not done',
    async (said, confirmBy) => {
      reads([], [{ ...HALF_WAY, confirmBy }]);
      email.queuedEmailState.mockResolvedValue(said);

      await service.run(NOW);

      expect(tx.secondStepReset.updateMany.mock.calls).toEqual([
        [
          {
            where: {
              id: 'reset-1',
              state: 'WAITING',
              confirmedAt: HALF_WAY.confirmedAt,
              // Its confirmation may end at this very moment.
              toldAt: null,
              emailLeftAt: null,
            },
            data: {
              state: 'STOPPED',
              endedAt: NOW,
              endedBy: 'NOT_TOLD',
              tokenHash: null,
            },
          },
        ],
      ]);
      nothingTakenOff();
      outcomeWritten('notDone');
      expect(email.dropQueuedEmail.mock.calls).toEqual(
        said === 'waiting' ? [[HALF_WAY_JOB]] : [],
      );
    },
  );

  it('goes on with the rest when one left half-way fails', async () => {
    reads([DUE], [HALF_WAY]);
    email.queuedEmailState.mockRejectedValueOnce(new Error('no queue'));

    await service.run(NOW);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(tx.signIn.update).toHaveBeenCalledTimes(1);
  });

  it('takes off the second step, its codes and the sessions of that sign-in, in one transaction', async () => {
    await service.run(NOW);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.secondStepReset.updateMany.mock.calls).toEqual([
      [
        {
          where: DUE_WHERE,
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
    // Its passkeys stay: nobody asked for them to go.
    expect(tx.passkey.deleteMany).not.toHaveBeenCalled();
  });

  const ASKED = new Date('2027-02-01T10:00:00.000Z');
  const LATER = new Date('2027-12-01T10:00:00.000Z');
  const leaving = (scheduledDeletionAt: Date) =>
    signIn({
      isTwoFactorEnabled: false,
      user: {
        ...signIn().user,
        isActive: false,
        deletedAt: ASKED,
        scheduledDeletionAt,
      },
    });

  it('is done for an account that is to be deleted and can still come back', async () => {
    tx.signIn.findUnique.mockResolvedValue(leaving(LATER));
    reads([{ ...DUE, removesPasskeys: true }]);
    await service.run(NOW);
    expect(tx.passkey.deleteMany).toHaveBeenCalledTimes(1);
    outcomeWritten('donePasskeys');

    vi.clearAllMocks();
    tx.signIn.findUnique.mockResolvedValue({
      ...leaving(LATER),
      isTwoFactorEnabled: true,
    });
    reads([DUE]);
    await service.run(NOW);
    outcomeWritten('done');
  });

  it('tells its person that the passkeys are still there when it is not done, with the second step off as well', async () => {
    // Its time to come back is over.
    tx.signIn.findUnique.mockResolvedValue(leaving(NOW));
    reads([{ ...DUE, removesPasskeys: true }]);

    await service.run(NOW);

    endedNotAllowed();
    expect(tx.passkey.deleteMany).not.toHaveBeenCalled();
    outcomeWritten('notDonePasskeys');
  });

  it.each([true, false])(
    'removes the passkeys when it was asked for, with the second step on (%s) or not',
    async (isTwoFactorEnabled) => {
      reads([{ ...DUE, removesPasskeys: true }]);
      tx.signIn.findUnique.mockResolvedValue(signIn({ isTwoFactorEnabled }));

      await service.run(NOW);

      expect(tx.passkey.deleteMany.mock.calls).toEqual([
        [{ where: { signInId: 'sign-in-1' } }],
      ]);
      // Before the sessions are closed: none is opened with one after that.
      expect(tx.passkey.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
        tx.refreshToken.deleteMany.mock.invocationCallOrder[0],
      );
      outcomeWritten('donePasskeys');
      expect(tx.adminAuditLog.create.mock.calls[0][0].data.details).toBe(
        '{"signInId":"sign-in-1","removesPasskeys":true}',
      );
    },
  );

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
    outcomeWritten('done');
    expect(outbox.triggerImmediatePublish).toHaveBeenCalledTimes(1);
  });

  it('is done for a Profile that staff paused because somebody else got into it, and not for a sanctioned one', async () => {
    const paused = (suspensionCause: string) =>
      tx.signIn.findUnique.mockResolvedValue(
        signIn({
          profiles: [
            {
              id: 'p-1',
              isAccountBanned: false,
              suspendedUntil: LATER,
              suspensionCause,
            },
          ],
        }),
      );
    paused('COMPROMISED');
    await service.run(NOW);
    outcomeWritten('done');

    vi.clearAllMocks();
    paused('SPAM');
    await service.run(NOW);
    endedNotAllowed();
  });

  it('does nothing to one whose time has not come', async () => {
    reads([{ ...DUE, endsAt: new Date(NOW.getTime() + 1) }]);

    await service.run(NOW);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.secondStepReset.updateMany).toHaveBeenCalledTimes(1);
  });

  // One whose email no run has seen to have left, `ago` after it was confirmed.
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  const unseen = (ago: number | null, said: string) => {
    const confirmedAt = ago === null ? null : new Date(NOW.getTime() - ago);
    const state = confirmedAt ? 'WAITING' : 'UNCONFIRMED';
    prisma.secondStepReset.updateMany.mockResolvedValue({ count: 1 });
    reads([
      { ...DUE, state, confirmedAt, toldAt: confirmedAt, emailLeftAt: null },
    ]);
    email.queuedEmailState.mockResolvedValue(said);
    return {
      job: `second-step-reset-reset-1-${confirmedAt?.getTime() ?? 'asked'}`,
      where: { id: 'reset-1', state, confirmedAt, emailLeftAt: null },
      asRead: {
        id: 'reset-1',
        state,
        confirmedAt,
        toldAt: confirmedAt,
        emailLeftAt: null,
      },
    };
  };

  it('writes down when its email is first seen to have left, and does nothing else that run', async () => {
    const { job, where } = unseen(DAY - 1, 'left');

    await service.run(NOW);

    expect(email.queuedEmailState.mock.calls).toEqual([[job]]);
    expect(prisma.secondStepReset.updateMany).toHaveBeenLastCalledWith({
      where,
      data: { emailLeftAt: NOW },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['while its email waits, up to a day', DAY - 1, 'waiting'],
    ['while it is to be confirmed, its email waiting', null, 'waiting'],
    ['while it is to be confirmed, its email gone', null, 'left'],
    ['while it is to be confirmed, its email forgotten', null, 'unknown'],
  ])('is left as it is %s', async (_, ago, said) => {
    unseen(ago, said);

    await service.run(NOW);
    expect(prisma.secondStepReset.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['the email to confirm it could not be delivered', null, 'givenUp'],
    ['the email that says when could not be delivered', HOUR, 'givenUp'],
    ['the queue does not know its email', HOUR, 'unknown'],
    ['its email has not left in a day', DAY, 'waiting'],
    ['its email is seen to have left after a day', DAY, 'left'],
  ])('ends when %s', async (_, ago, said) => {
    const { job, asRead } = unseen(ago, said);

    await service.run(NOW);

    expect(tx.secondStepReset.updateMany.mock.calls).toEqual([
      [
        {
          where: asRead,
          data: {
            state: 'STOPPED',
            endedAt: NOW,
            endedBy: 'NOT_TOLD',
            tokenHash: null,
          },
        },
      ],
    ]);
    nothingTakenOff();
    // Whoever confirmed it was waiting for it.
    if (ago === null) expect(outbox.enqueue).not.toHaveBeenCalled();
    else outcomeWritten('notDone');
    // One that waits would say what is no longer so.
    expect(email.dropQueuedEmail.mock.calls).toEqual(
      said === 'waiting' ? [[job]] : [],
    );
  });

  it('finds in the queue the emails that left up to a day ago, and all those sent between two runs', () => {
    const { defaultJobOptions, workerOptions } = getQueuePolicy(
      QUEUE_NAMES.EMAIL_PROCESSING,
    );
    const kept = defaultJobOptions.removeOnComplete as {
      age: number;
      count: number;
    };
    expect(kept.age * 1000).toBeGreaterThan(TOLD_WITHIN_MS);
    // Five minutes of every worker sending three emails a second.
    expect(kept.count).toBeGreaterThan(
      5 * 60 * 3 * (workerOptions.concurrency ?? 1),
    );
  });

  it('takes the email that waits out before it ends, and leaves for the next run one that is leaving', async () => {
    unseen(DAY, 'waiting');
    await service.run(NOW);
    expect(email.dropQueuedEmail.mock.invocationCallOrder[0]).toBeLessThan(
      tx.secondStepReset.updateMany.mock.invocationCallOrder[0],
    );

    vi.clearAllMocks();
    email.dropQueuedEmail.mockResolvedValue(false);
    await service.run(NOW);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('says nothing of one that something else ended or confirmed meanwhile', async () => {
    unseen(DAY, 'waiting');
    tx.secondStepReset.updateMany.mockResolvedValue({ count: 0 });

    await service.run(NOW);
    expect(outbox.enqueue).not.toHaveBeenCalled();
    expect(outbox.triggerImmediatePublish).not.toHaveBeenCalled();
  });

  it('takes nothing off when another server did it, or something stopped it', async () => {
    tx.secondStepReset.updateMany.mockResolvedValue({ count: 0 });

    await service.run(NOW);
    nothingTakenOff();
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('takes nothing off when the sign-in is gone', async () => {
    tx.signIn.findUnique.mockResolvedValue(null);

    await service.run(NOW);
    expect(tx.secondStepReset.updateMany).not.toHaveBeenCalled();
    nothingTakenOff();
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  const endedNotAllowed = () => {
    expect(tx.secondStepReset.updateMany).toHaveBeenCalledWith({
      where: DUE_WHERE,
      data: {
        state: 'STOPPED',
        endedAt: NOW,
        endedBy: 'NOT_ALLOWED',
        tokenHash: null,
      },
    });
    nothingTakenOff();
  };

  it.each([
    ['its account was sanctioned', { profiles: [] }, 0],
    ['its password has to be reset', { passwordResetRequiredAt: NOW }, 0],
    ['its password was reset by email', { passwordResetByEmailAt: NOW }, 0],
    ['its person has staff access now', {}, 1],
  ])(
    'ends it without taking anything off, and tells its person, when %s',
    async (_, over, staff) => {
      tx.signIn.findUnique.mockResolvedValue(signIn(over));
      tx.adminIdentity.count.mockResolvedValue(staff);

      await service.run(NOW);

      endedNotAllowed();
      outcomeWritten('notDone');
    },
  );

  it('says nothing of a second step that was off already', async () => {
    tx.signIn.findUnique.mockResolvedValue(
      signIn({ isTwoFactorEnabled: false }),
    );

    await service.run(NOW);

    endedNotAllowed();
    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it('leaves one that fails for the next run, says so without what it was writing, and goes on', async () => {
    reads([
      { ...DUE, emailLeftAt: null },
      { ...DUE, id: 'reset-2', signInId: 'sign-in-2' },
      { ...DUE, id: 'reset-3', signInId: 'sign-in-3' },
      { ...DUE, id: 'reset-4', signInId: 'sign-in-4' },
    ]);
    // The queue cannot say where the email of the first is.
    email.queuedEmailState.mockRejectedValueOnce(new RangeError('redis'));
    prisma.$transaction
      .mockRejectedValueOnce(new TypeError('own@example.com'))
      .mockRejectedValueOnce('down');

    await service.run(NOW);

    expect(logged.mock.calls).toEqual([
      ['Second step reset reset-1 was not looked at: RangeError'],
      ['Second step reset reset-2 was not looked at: TypeError'],
      ['Second step reset reset-3 was not looked at: unknown error'],
    ]);
    expect(tx.signIn.update.mock.calls).toEqual([
      [expect.objectContaining({ where: { id: 'sign-in-4' } })],
    ]);
  });

  it('does not stop the server when the database cannot be read', async () => {
    prisma.secondStepReset.findMany.mockRejectedValue(new Error('down'));

    await expect(service.run()).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalledTimes(1);
  });
});
