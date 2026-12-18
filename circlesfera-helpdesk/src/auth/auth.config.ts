import { hkdfSync } from 'node:crypto';

/** What the agents' sign-in needs from the environment, read once at start. */
export interface AuthConfig {
  /** The AES-256-GCM key the TOTP secrets are kept with. */
  totpKey: Buffer;
  /** The HMAC-SHA256 key recovery codes are kept with. */
  recoveryCodeKey: Buffer;
  /**
   * The one origin a state-changing request may come from. Null only in
   * development and test, where a request that names an origin is refused.
   */
  webOrigin: string | null;
  /** Whether the session cookie is sent over HTTPS only. */
  secureCookies: boolean;
}

export const AUTH_CONFIG = Symbol('AUTH_CONFIG');

// Everywhere else, an unset NODE_ENV included, is treated as production.
const RELAXED_ENVIRONMENTS = new Set(['development', 'test']);

/** Whether NODE_ENV is development or test, where some settings are relaxed. */
export function isRelaxedEnvironment(env: NodeJS.ProcessEnv): boolean {
  return RELAXED_ENVIRONMENTS.has(env.NODE_ENV ?? '');
}

// One secret, one key per use: HKDF-SHA256 with a label for each, so the
// TOTP box and the recovery-code HMAC never share a key.
export const TOTP_KEY_INFO = 'circlesfera-helpdesk/totp-secret-box/v1';
export const RECOVERY_CODE_KEY_INFO =
  'circlesfera-helpdesk/recovery-code-hmac/v1';

export function deriveKey(authKey: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', authKey, Buffer.alloc(0), info, 32));
}

/**
 * Reads the sign-in settings; stops the start when one is missing or
 * malformed, as HELPDESK_DATABASE_URL does. The messages name the variable,
 * never its value.
 */
export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env) {
  const relaxed = isRelaxedEnvironment(env);
  const authKey = keyOf('HELPDESK_AUTH_KEY', env.HELPDESK_AUTH_KEY);
  const config: AuthConfig = {
    totpKey: deriveKey(authKey, TOTP_KEY_INFO),
    recoveryCodeKey: deriveKey(authKey, RECOVERY_CODE_KEY_INFO),
    webOrigin: webOrigin(env.HELPDESK_WEB_ORIGIN, relaxed),
    secureCookies: !relaxed,
  };
  return config;
}

/**
 * A key setting: 32 random bytes in base64. The messages name the variable,
 * never its value.
 */
export function keyOf(name: string, value: string | undefined): Buffer {
  if (!value) {
    throw new Error(`${name} is not defined`);
  }
  const key = Buffer.from(value, 'base64');
  // Buffer.from skips what is not base64: the value must be exactly the
  // encoding of 32 bytes.
  if (key.length !== 32 || key.toString('base64') !== value) {
    throw new Error(`${name} must be 32 random bytes in base64`);
  }
  return key;
}

function webOrigin(value: string | undefined, relaxed: boolean) {
  if (!value) {
    if (relaxed) return null;
    throw new Error('HELPDESK_WEB_ORIGIN is not defined');
  }
  if (originOf(value) !== value) {
    throw new Error(
      'HELPDESK_WEB_ORIGIN must be an origin, such as https://helpdesk.example.com',
    );
  }
  return value;
}

function originOf(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}
