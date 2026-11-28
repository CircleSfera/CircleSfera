import { createHash, createHmac, randomBytes } from 'node:crypto';

/** A random 32-byte token, as it travels: in a cookie, a body or a terminal. */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/** What is kept of a token: its SHA-256, never the token. */
export function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// 32 letters and digits, without l and o, which read as 1 and 0: one random
// byte gives one of them with no bias (byte & 31).
const RECOVERY_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
export const RECOVERY_CODE_COUNT = 10;

/** One recovery code, as the agent writes it down: `xxxxx-xxxxx` (50 bits). */
export function newRecoveryCode(): string {
  const letters = [...randomBytes(10)].map(
    (byte) => RECOVERY_ALPHABET[byte & 31],
  );
  return `${letters.slice(0, 5).join('')}-${letters.slice(5).join('')}`;
}

/** A recovery code as it is compared: lower-case, letters and digits only. */
export function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * What is kept of a recovery code: its HMAC-SHA256 under a server key, so a
 * copy of the table cannot be checked against all 2^50 codes offline.
 */
export function recoveryCodeHash(key: Buffer, code: string): string {
  return createHmac('sha256', key)
    .update(normalizeRecoveryCode(code))
    .digest('hex');
}
