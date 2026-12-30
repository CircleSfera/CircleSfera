import type { Prisma } from '@prisma/client';
import { verifySync } from 'otplib';

/**
 * Takes a two-step verification code for a sign-in, once: a right code is
 * accepted only if its time step is later than that of the last code the
 * sign-in used, and that step is kept by the same write that checks it, so a
 * code seen over a shoulder, or sent twice at once, works only once. A
 * malformed secret makes otplib throw: that is a wrong code.
 *
 * It is taken only while the sign-in still holds `storedSecret`, the one the
 * code is checked with, as it is stored. `change` is what the code confirms,
 * written by that same write, and `onlyWhile` anything else that must still be
 * true then.
 */
export async function takeTotpCodeOnce(
  prisma: Pick<Prisma.TransactionClient, 'signIn'>,
  signInId: string,
  token: string,
  secret: string,
  storedSecret: string,
  change?: Prisma.SignInUpdateManyMutationInput,
  onlyWhile?: Pick<Prisma.SignInWhereInput, 'isTwoFactorEnabled'>,
): Promise<boolean> {
  let timeStep: number;
  try {
    const result = verifySync({ token, secret, epochTolerance: 120 });
    // A TOTP result names its time step; anything else is no code here.
    if (
      result?.valid !== true ||
      !('timeStep' in result) ||
      typeof result.timeStep !== 'number'
    ) {
      return false;
    }
    timeStep = result.timeStep;
  } catch {
    return false;
  }
  const taken = await prisma.signIn.updateMany({
    where: {
      ...onlyWhile,
      id: signInId,
      twoFactorSecret: storedSecret,
      OR: [
        { twoFactorLastTimeStep: null },
        { twoFactorLastTimeStep: { lt: timeStep } },
      ],
    },
    data: { ...change, twoFactorLastTimeStep: timeStep },
  });
  return taken.count === 1;
}
