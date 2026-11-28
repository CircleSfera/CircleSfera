/** What the agents' sign-in needs from the environment, read once at start. */
export interface AuthConfig {
  /** The AES-256-GCM key the TOTP secrets are kept with. */
  totpKey: Buffer;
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

/**
 * Reads the sign-in settings; stops the start when one is missing or
 * malformed, as HELPDESK_DATABASE_URL does. The messages name the variable,
 * never its value.
 */
export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env) {
  const relaxed = RELAXED_ENVIRONMENTS.has(env.NODE_ENV ?? '');
  const config: AuthConfig = {
    totpKey: totpEncryptionKey(env.HELPDESK_TOTP_ENCRYPTION_KEY),
    webOrigin: webOrigin(env.HELPDESK_WEB_ORIGIN, relaxed),
    secureCookies: !relaxed,
  };
  return config;
}

function totpEncryptionKey(value: string | undefined): Buffer {
  if (!value) {
    throw new Error('HELPDESK_TOTP_ENCRYPTION_KEY is not defined');
  }
  const key = Buffer.from(value, 'base64');
  // Buffer.from skips what is not base64: the value must be exactly the
  // encoding of 32 bytes.
  if (key.length !== 32 || key.toString('base64') !== value) {
    throw new Error(
      'HELPDESK_TOTP_ENCRYPTION_KEY must be 32 random bytes in base64',
    );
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
