import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AdminAction, type Prisma } from '@prisma/client';
import { EmailService } from '../../email/email.service.js';
import { OutboxService } from '../../outbox/outbox.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  deleteRefreshTokens,
  retryOnDeadlock,
} from '../refresh-token-deletion.js';
import {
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

// How many open ones a run looks at. Staff start each by hand and it lasts a
// few days, so they are never near as many.
export const OPEN_RESETS_PER_RUN = 1000;

// How long a confirmation may take to have its email on its way. After that,
// the server that was sending it is gone.
export const UNTOLD_PATIENCE_MS = 10 * 60 * 1000;

// How long after the confirmation its email may be seen to have left. The rest
// of the wait, two days at least, is what its person always has to stop it.
export const TOLD_WITHIN_MS = 24 * 60 * 60 * 1000;

const OPEN_SELECT = {
  id: true,
  signInId: true,
  state: true,
  confirmedAt: true,
  emailLeftAt: true,
  endsAt: true,
} satisfies Prisma.SecondStepResetSelect;
type OpenRow = Prisma.SecondStepResetGetPayload<{ select: typeof OPEN_SELECT }>;

/**
 * Carries out the resets of the second step whose wait is over, and writes
 * down those nobody confirmed in time.
 *
 * None is done to somebody who was not told. One confirmed whose email never
 * got to the queue is to be confirmed again. Once in the queue, a run writes
 * down that the email left when it sees so, and only one with that is carried
 * out. One whose email could not be delivered, is not known by the queue or
 * has not left in a day ends.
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
    @Inject(EmailService) private readonly emailService: EmailService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  @Cron(CronExpression.EVERY_5_MINUTES)
  async run(now: Date = new Date()): Promise<void> {
    try {
      await this.prisma.secondStepReset.updateMany({
        where: {
          state: 'WAITING',
          toldAt: null,
          confirmedAt: { lte: new Date(now.getTime() - UNTOLD_PATIENCE_MS) },
        },
        data: { state: 'UNCONFIRMED', confirmedAt: null },
      });
      await this.prisma.secondStepReset.updateMany({
        where: { state: 'UNCONFIRMED', confirmBy: { lte: now } },
        data: endedReset('EXPIRED', now),
      });
      const open = await this.prisma.secondStepReset.findMany({
        where: {
          OR: [
            { state: 'UNCONFIRMED' },
            { state: 'WAITING', toldAt: { not: null } },
          ],
        },
        orderBy: { createdAt: 'asc' },
        take: OPEN_RESETS_PER_RUN,
        select: OPEN_SELECT,
      });
      for (const reset of open) {
        await this.look(reset, now).catch((error: unknown) =>
          // Named, never its message: it may hold what it was writing.
          this.logger.error(
            `Second step reset ${reset.id} was not looked at: ${error instanceof Error ? error.name : 'unknown error'}`,
          ),
        );
      }
    } catch (error) {
      this.logger.error('Error in the second step resets cron job', error);
    }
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

    const job = resetEmailJob(reset);
    const email = await this.emailService.queuedEmailState(job);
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
    const ended = await retryOnDeadlock(() => this.endUntold(reset, now));
    if (!ended) return;
    // It would say that it is going to be done.
    if (email === 'waiting') await this.emailService.dropQueuedEmail(job);
    this.outbox.triggerImmediatePublish();
  }

  // Ends one whose email is not known to have left. Whoever confirmed it
  // expects it to be done, and is told that it was not.
  private async endUntold(
    { id, signInId, state, confirmedAt }: OpenRow,
    now: Date,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      await holdSignIn(tx, signInId);
      const { count } = await tx.secondStepReset.updateMany({
        where: { id, state, confirmedAt, emailLeftAt: null },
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
          'notDone',
          id,
          signIn,
        );
      }
      return true;
    });
  }

  private async carryOut({ id, signInId }: OpenRow, now: Date): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await holdSignIn(tx, signInId);
      const signIn = await tx.signIn.findUnique({
        where: { id: signInId },
        select: RESET_SIGN_IN_SELECT,
      });
      // Gone, and its reset with it.
      if (!signIn) return;

      // What it was started for may not hold any more: sanctioned meanwhile,
      // on its way to being deleted, now of the staff, with a password to be
      // reset, or off already.
      const refused = await whyNoReset(tx, signIn, now);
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
        refused ? 'notDone' : 'done',
        id,
        signIn,
      );
      if (refused) return;

      const { userId } = signIn;
      await tx.signIn.update({ where: { id: signInId }, data: SWITCHED_OFF });
      await tx.recoveryCode.deleteMany({ where: { signInId } });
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
          details: JSON.stringify({ signInId }),
        },
      });
    });
  }
}
