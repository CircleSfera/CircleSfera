import type { Prisma, SecondStepReset } from '@prisma/client';
import { toSupportedLocale } from '../../common/constants/locale.constants.js';
import {
  QUEUE_NAMES,
  SECOND_STEP_RESET_JOB_PREFIX,
} from '../../common/constants/queue-policy.constants.js';
import type { SecondStepResetOutcome } from '../../email/account-emails.service.js';
import { AccountEmailsService } from '../../email/account-emails.service.js';
import type { OutboxService } from '../../outbox/outbox.service.js';
import type { ResetSignIn } from './second-step-reset-rules.js';

/**
 * The job of the email a reset cannot go on without: the one that asks to
 * confirm it or, once confirmed, the one that says when it will be done. Each
 * confirmation has its own, as the queue takes an id once.
 */
export function resetEmailJob(
  reset: Pick<SecondStepReset, 'id' | 'confirmedAt'>,
): string {
  return `${SECOND_STEP_RESET_JOB_PREFIX}${reset.id}-${reset.confirmedAt?.getTime() ?? 'asked'}`;
}

/** How its person is told that a reset was not done. */
export function notDone(removesPasskeys: boolean): SecondStepResetOutcome {
  return removesPasskeys ? 'notDonePasskeys' : 'notDone';
}

/**
 * Tells the person how a reset ended, that it was done or that it could not
 * be: written in the transaction that ends it, so that it is never lost.
 * That it stays on is not said of a second step that was off already.
 */
export async function writeOutcomeEmail(
  tx: Prisma.TransactionClient,
  by: { outbox: OutboxService; emailService: AccountEmailsService },
  step: SecondStepResetOutcome,
  resetId: string,
  signIn: ResetSignIn,
): Promise<void> {
  if (step === 'notDone' && !signIn.isTwoFactorEnabled) return;
  await by.outbox.enqueue(tx, {
    queueName: QUEUE_NAMES.EMAIL_PROCESSING,
    eventName: 'send-transactional-email',
    payload: {
      ...by.emailService.secondStepResetOutcomeMail(
        signIn.email,
        toSupportedLocale(signIn.user.locale),
        step,
      ),
    },
    options: {
      jobId: `${SECOND_STEP_RESET_JOB_PREFIX}${resetId}-${step}`,
      // Before the emails that wait already.
      lifo: true,
    },
  });
}
