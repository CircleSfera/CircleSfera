import { generateSecret, generateURI, verifySync } from 'otplib';

/** A code of the step before or after the current one is still right. */
const TOLERANCE_SECONDS = 30;

/**
 * TOTP, through otplib. An object, so a test can count how many codes are
 * checked.
 */
export const totp = {
  newSecret(): string {
    return generateSecret();
  },

  uri(issuer: string, label: string, secret: string): string {
    return generateURI({ issuer, label, secret });
  },

  /** The time step of a right code, or null. Six digits, nothing else. */
  timeStep(secret: string, code: string): number | null {
    if (!/^\d{6}$/.test(code)) return null;
    const result = verifySync({
      token: code,
      secret,
      epochTolerance: TOLERANCE_SECONDS,
    });
    // A right TOTP code names the time step it belongs to.
    return result.valid ? (result as { timeStep: number }).timeStep : null;
  },
};
