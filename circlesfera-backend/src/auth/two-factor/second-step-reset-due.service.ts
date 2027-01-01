import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AdminAction, type Prisma } from '@prisma/client';
import { AccountEmailsService } from '../../email/account-emails.service.js';
import type { QueuedEmailState } from '../../email/email-delivery.service.js';
import { EmailDeliveryService } from '../../email/email-delivery.service.js';
import { OutboxService } from '../../outbox/outbox.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  deleteRefreshTokens,
  retryOnDeadlock,
} from '../refresh-token-deletion.js';
import {
  notDone,
  resetEmailJob,
  writeOutcomeEmail,
} from './second-step-reset-emails.js';
import {
  endedReset,
  holdSignIn,
  RESET_SIGN_IN_SELECT,
  SWITCHED_OFF,
  whyNoReset,
} from './second-step-reset-rules.js';

// How many a run looks at. Those with nothing to do yet are not read, so they
// never keep the others from being looked at.
export const OPEN_RESETS_PER_RUN = 1000;

// How long a confirmation may take to have its email on its way. After that,
// the server that was sending it is gone.
export const UNTOLD_PATIENCE_MS = 10 * 60 * 1000;

// The least time somebody has to come back and confirm it again. With less, it
// would run out before they knew that it was needed.
export const TIME_TO_CONFIRM_AGAIN_MS = 60 * 60 * 1000;

// How long after the confirmation its email may be seen to have left. The rest
// of the wait, two days at least, is what its person always has to stop it.
export const TOLD_WITHIN_MS = 24 * 60 * 60 * 1000;

const OPEN_SELECT = {
  id: true,
  signInId: true,
  state: true,
  confirmBy: true,
  confirmedAt: true,
  toldAt: true,
  emailLeftAt: true,
  endsAt: true,
  removesPasskeys: true,
} satisfies Prisma.SecondStepResetSelect;
type OpenRow = Prisma.SecondStepResetGetPayload<{ select: typeof OPEN_SELECT }>;

/**
 * Carries out the resets of the second step whose wait is over, and writes
 * down those nobody confirmed in time.
 *
 * None is done to somebody who was not told. One confirmed whose email never
 * got to the queue is to be confirmed again, while there is time to; with
 * hardly any left, or if the email did get there and the server was gone before
 * it wrote so, it ends and its person, who may expect it to be done, is told
 * that it was not. Once in the queue, a run writes down that the email left
 * when it sees so, and only one with that is carried out. One whose email could
 * not be delivered, is not known by the queue or has not left in a day ends.
 *
 * Each holds its sign-in first, and then takes the reset in the write that
 * checks it is still waiting and its time has come, so a second server, or a
 * run that comes late, finds nothing left to do; and whatever stops one, which
 * takes the two in that order too, comes wholly before it or wholly after. One
 * that fails is left as it was for the next run.
 */
@Injectable()
export class SecondStepResetDueService {
  private readonly logger = new Logger(SecondStepResetDueService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AccountEmailsService)
    private readonly emailService: AccountEmailsService,
    @Inject(EmailDeliveryService)
    private readonly delivery: EmailDeliveryService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async run(now: Date = new Date()): Promise<void> {
    try {
      const unfinished = await this.prisma.secondStepReset.findMany({
        where: {
          state: 'WAITING',
          toldAt: null,
          confirmedAt: { lte: new Date(now.getTime() - UNTOLD_PATIENCE_MS) },
        },
        orderBy: { createdAt: 'asc' },
        take: OPEN_RESETS_PER_RUN,
        select: OPEN_SELECT,
      });
      await this.each(unfinished, (reset) => this.finish(reset, now));
      await this.prisma.secondStepReset.updateMany({
        where: { state: 'UNCONFIRMED', confirmBy: { lte: now } },
        data: endedReset('EXPIRED', now),
      });
      const open = await this.prisma.secondStepReset.findMany({
        where: {
          OR: [
            { state: 'UNCONFIRMED' },
            {
              state: 'WAITING',
              toldAt: { not: null },
              OR: [{ emailLeftAt: null }, { endsAt: { lte: now } }],
            },
          ],
        },
        // Those nobody has confirmed go last: nothing of theirs is urgent.
        orderBy: [
          { confirmedAt: { sort: 'asc', nulls: 'last' } },
          { createdAt: 'asc' },
        ],
        take: OPEN_RESETS_PER_RUN,
        select: OPEN_SELECT,
      });
      await this.each(open, (reset) => this.look(reset, now));
    } catch (error) {
      this.logger.error('Error in the second step resets cron job', error);
    }
  }

  // One that fails does not keep the others from being looked at.
  private async each(
    resets: OpenRow[],
    act: (reset: OpenRow) => Promise<void>,
  ): Promise<void> {
    for (const reset of resets) {
      await act(reset).catch((error: unknown) =>
        // Named, never its message: it may hold what it was writing.
        this.logger.error(
          `Second step reset ${reset.id} was not looked at: ${error instanceof Error ? error.name : 'unknown error'}`,
        ),
      );
    }
  }

  // One confirmed whose server was gone before it wrote that its email was
  // handed to the queue.
  private async finish(reset: OpenRow, now: Date): Promise<void> {
    const { id, state, confirmBy, confirmedAt } = reset;
    const email = await this.delivery.queuedEmailState(resetEmailJob(reset));
    const timeLeft = confirmBy.getTime() - now.getTime();
    if (email !== 'unknown' || timeLeft < TIME_TO_CONFIRM_AGAIN_MS) {
      await this.end(reset, email, now);
      return;
    }
    await this.prisma.secondStepReset.updateMany({
      where: { id, state, confirmedAt, toldAt: null },
      data: { state: 'UNCONFIRMED', confirmedAt: null },
    });
  }

  // What is to be done now with one that goes on, by where its email is.
  private async look(reset: OpenRow, now: Date): Promise<void> {
    const { id, state, confirmedAt, emailLeftAt, endsAt } = reset;
    if (emailLeftAt) {
      if (!endsAt || endsAt > now) return;
      await retryOnDeadlock(() => this.carryOut(reset, now));
      this.outbox.triggerImmediatePublish();
      return;
    }

    const email = await this.delivery.queuedEmailState(resetEmailJob(reset));
    if (email !== 'givenUp') {
      // The one that asks to confirm it: nothing happens without an answer.
      if (!confirmedAt) return;
      const inTime = now.getTime() - confirmedAt.getTime() < TOLD_WITHIN_MS;
      if (inTime && email === 'waiting') return;
      if (inTime && email === 'left') {
        await this.prisma.secondStepReset.updateMany({
          // Only while that is still its email: another may have been sent.
          where: { id, state, confirmedAt, emailLeftAt: null },
          data: { emailLeftAt: now },
        });
        return;
      }
    }
    await this.end(reset, email, now);
  }

  private async end(
    reset: OpenRow,
    email: QueuedEmailState,
    now: Date,
  ): Promise<void> {
    // It would say that it is going to be done, after the one that says that
    // it was not: it goes first, and one that is leaving at this moment is
    // left for the next run.
    if (
      email === 'waiting' &&
      !(await this.delivery.dropQueuedEmail(resetEmailJob(reset)))
    ) {
      return;
    }
    const ended = await retryOnDeadlock(() => this.endUntold(reset, now));
    if (ended) this.outbox.triggerImmediatePublish();
  }

  // Ends one whose email is not known to have left. Whoever confirmed it
  // expects it to be done, and is told that it was not.
  private async endUntold(
    { id, signInId, state, confirmedAt, toldAt, removesPasskeys }: OpenRow,
    now: Date,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await holdSignIn(tx, signInId);
      const { count } = await tx.secondStepReset.updateMany({
        // As it was read: its confirmation may have ended meanwhile.
        where: { id, state, confirmedAt, toldAt, emailLeftAt: null },
        data: endedReset('STOPPED', now, 'NOT_TOLD'),
      });
      if (count === 0) return false;
      const signIn = confirmedAt
        ? await tx.signIn.findUnique({
            where: { id: signInId },
            select: RESET_SIGN_IN_SELECT,
          })
        : null;
      if (signIn) {
        await writeOutcomeEmail(
          tx,
          { outbox: this.outbox, emailService: this.emailService },
          notDone(removesPasskeys),
          id,
          signIn,
        );
      }
      return true;
    });
  }

  private async carryOut(
    { id, signInId, removesPasskeys }: OpenRow,
    now: Date,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await holdSignIn(tx, signInId);
      const signIn = await tx.signIn.findUnique({
        where: { id: signInId },
        select: RESET_SIGN_IN_SELECT,
      });
      // Gone, and its reset with it.
      if (!signIn) return;

      // What it was started for may not hold any more: the account was
      // sanctioned or can no longer come back from its deletion, it is now of
      // the staff, its password is to be reset, or the second step is off
      // already and there are no passkeys to remove with it.
      const refused = await whyNoReset(tx, signIn, now, {
        evenIfOff: removesPasskeys,
      });
      const { count } = await tx.secondStepReset.updateMany({
        where: {
          id,
          state: 'WAITING',
          emailLeftAt: { not: null },
          endsAt: { lte: now },
        },
        data: refused
          ? endedReset('STOPPED', now, 'NOT_ALLOWED')
          : endedReset('DONE', now),
      });
      if (count === 0) return;
      await writeOutcomeEmail(
        tx,
        { outbox: this.outbox, emailService: this.emailService },
        refused
          ? notDone(removesPasskeys)
          : removesPasskeys
            ? 'donePasskeys'
            : 'done',
        id,
        signIn,
      );
      if (refused) return;

      const { userId } = signIn;
      await tx.signIn.update({ where: { id: signInId }, data: SWITCHED_OFF });
      await tx.recoveryCode.deleteMany({ where: { signInId } });
      if (removesPasskeys) {
        // Before the sessions: none is opened with one of them after this.
        await tx.passkey.deleteMany({ where: { signInId } });
      }
      // As for a new password: a stored token that names no sign-in too.
      await deleteRefreshTokens(
        this.prisma,
        { userId, OR: [{ signInId }, { signInId: null }] },
        tx,
      );
      await tx.adminAuditLog.create({
        data: {
          action: AdminAction.SECOND_STEP_RESET_DONE,
          targetType: 'USER',
          targetId: userId,
          details: JSON.stringify({
            signInId,
            ...(removesPasskeys && { removesPasskeys }),
          }),
        },
      });
    });
  }
}
