import type { Prisma } from '@prisma/client';
import { stopReset } from './two-factor/second-step-reset-rules.js';

/**
 * Ends what was begun on a sign-in and not finished: whoever knew the old
 * password may have begun it. Called where a new password is written, in its
 * transaction and after it: a reset of the second step stops, no passkey is
 * stored for a registration already asked for, whatever session answers it,
 * and a second step that was being set up has to be set up again.
 */
export async function endBegunChanges(
  tx: Prisma.TransactionClient,
  signInId: string,
): Promise<void> {
  await stopReset(tx, { signInId }, 'PASSWORD');
  await tx.passkeyChallenge.deleteMany({ where: { signInId } });
  await tx.signIn.updateMany({
    where: {
      id: signInId,
      isTwoFactorEnabled: false,
      twoFactorSecret: { not: null },
    },
    data: { twoFactorSecret: null },
  });
}
