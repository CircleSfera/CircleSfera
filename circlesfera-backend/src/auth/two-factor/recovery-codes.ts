import { randomBytes } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { CryptoService } from '../../common/services/crypto.service.js';

// 32 letters and digits, without l and o, which read as 1 and 0: one random
// byte gives one of them with no bias (byte & 31).
const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
const HALF = 5;

/** How many codes a sign-in has when they are made. */
export const RECOVERY_CODE_COUNT = 10;
/** The longest a code may come, however the person writes it. */
export const RECOVERY_CODE_MAX_LENGTH = 64;

const KEY_PURPOSE = 'recovery-code';

type RecoveryCodes = Pick<Prisma.TransactionClient, 'recoveryCode'>;

/** One code, as the person writes it down: `xxxxx-xxxxx` (50 random bits). */
export function newRecoveryCode(): string {
  const letters = [...randomBytes(HALF * 2)].map(
    (byte) => ALPHABET[byte & (ALPHABET.length - 1)],
  );
  return `${letters.slice(0, HALF).join('')}-${letters.slice(HALF).join('')}`;
}

/** A code as it is compared: lower-case, letters and digits only. */
export function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Gives a sign-in new codes in the place of any it had, used or not, and
 * returns them: the only time they can be read. Called in the transaction
 * that lets the person have them, once its write holds the sign-in, so two
 * sets are never left together.
 */
export async function replaceRecoveryCodes(
  tx: RecoveryCodes,
  crypto: Pick<CryptoService, 'fingerprint'>,
  signInId: string,
): Promise<string[]> {
  const codes = new Set<string>();
  while (codes.size < RECOVERY_CODE_COUNT) codes.add(newRecoveryCode());
  await tx.recoveryCode.deleteMany({ where: { signInId } });
  await tx.recoveryCode.createMany({
    data: [...codes].map((code) => ({
      signInId,
      codeHash: crypto.fingerprint(KEY_PURPOSE, normalizeRecoveryCode(code)),
    })),
  });
  return [...codes];
}

/**
 * Takes a code of a sign-in, once: the write that marks it as used is the one
 * that checks it is the sign-in's and still unused, so the same code sent
 * twice at once is taken by one of them only.
 */
export async function takeRecoveryCodeOnce(
  prisma: RecoveryCodes,
  crypto: Pick<CryptoService, 'knownFingerprints'>,
  signInId: string,
  code: string,
): Promise<boolean> {
  const taken = await prisma.recoveryCode.updateMany({
    where: {
      signInId,
      codeHash: {
        in: crypto.knownFingerprints(KEY_PURPOSE, normalizeRecoveryCode(code)),
      },
      usedAt: null,
    },
    data: { usedAt: new Date() },
  });
  return taken.count === 1;
}

/** How many codes of a sign-in are still good. */
export function recoveryCodesLeft(
  prisma: RecoveryCodes,
  signInId: string,
): Promise<number> {
  return prisma.recoveryCode.count({ where: { signInId, usedAt: null } });
}
