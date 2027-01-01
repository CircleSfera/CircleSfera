import { createHash } from 'node:crypto';

// How long the token between the password and the second step lasts.
export const MFA_TOKEN_TTL = '5m';

// How long an open session goes before it has to be renewed.
export const ACCESS_TTL = '10m';

// A short fingerprint of an authenticator secret, never the secret.
export function secretMark(secret: string): string {
  return createHash('sha256').update(secret).digest('hex').slice(0, 32);
}

export type AdminTokenPair = {
  accessToken: string;
  refreshToken: string;
};

export type ClientMeta = { ip?: string; userAgent?: string };

// A new authenticator, shown this once, to be confirmed with its first code
// at the MFA step.
export type AuthenticatorSetup = {
  status: 'MFA_SETUP_REQUIRED';
  mfaToken: string;
  otpauthUrl: string;
  secret: string;
  qrCodeDataUrl: string;
};

// An external reviewer's session: when it began, carried through every
// renewal, and when the reviewer's access ends.
export type ReviewerSession = { startedAt: number; accessExpiresAt: Date };
