import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AdminAction } from '@prisma/client';
import { toSupportedLocale } from '../../common/constants/locale.constants.js';
import { QUEUE_NAMES } from '../../common/constants/queue-policy.constants.js';
import { EmailService } from '../../email/email.service.js';
import { OutboxService } from '../../outbox/outbox.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  deleteRefreshTokens,
  retryOnDeadlock,
} from '../refresh-token-deletion.js';
import {
  endedReset,
  holdSignIn,
  RESET_SIGN_IN_SELECT,
  SWITCHED_OFF,
  whyNoReset,
} from './second-step-reset-rules.js';

// How many one run carries out at most; the rest wait for the next.
export const DUE_RESETS_PER_RUN = 100;

/**
 * Carries out the resets of the second step whose wait is over, and writes
 * down those nobody confirmed in time.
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
        where: { state: 'UNCONFIRMED', confirmBy: { lte: now } },
        data: endedReset('EXPIRED', now),
      });
      const due = await this.prisma.secondStepReset.findMany({
        where: { state: 'WAITING', endsAt: { lte: now } },
        orderBy: { endsAt: 'asc' },
        take: DUE_RESETS_PER_RUN,
        select: { id: true, signInId: true },
      });
      for (const reset of due) {
        await retryOnDeadlock(() => this.carryOut(reset, now)).catch(
          (error: unknown) =>
            // Named, never its message: it may hold what it was writing.
            this.logger.error(
              `Second step reset ${reset.id} was not carried out: ${error instanceof Error ? error.name : 'unknown error'}`,
            ),
        );
      }
      if (due.length > 0) this.outbox.triggerImmediatePublish();
    } catch (error) {
      this.logger.error('Error in the second step resets cron job', error);
    }
  }

  private async carryOut(
    { id, signInId }: { id: string; signInId: string },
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

      // What it was started for may not hold any more: sanctioned meanwhile,
      // on its way to being deleted, now of the staff, or off already.
      const refused = await whyNoReset(tx, signIn, now);
      const { count } = await tx.secondStepReset.updateMany({
        where: { id, state: 'WAITING', endsAt: { lte: now } },
        data: refused
          ? endedReset('STOPPED', now, 'NOT_ALLOWED')
          : endedReset('DONE', now),
      });
      if (count === 0 || refused) return;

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
      // Written with what it tells, so that it is never lost.
      await this.outbox.enqueue(tx, {
        queueName: QUEUE_NAMES.EMAIL_PROCESSING,
        eventName: 'send-transactional-email',
        payload: {
          ...this.emailService.secondStepResetDoneMail(
            signIn.email,
            toSupportedLocale(signIn.user.locale),
          ),
        },
        options: { jobId: `second-step-reset-${id}` },
      });
    });
  }
}
