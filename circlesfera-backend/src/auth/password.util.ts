import { randomBytes } from 'node:crypto';
import * as argon2 from 'argon2';
import * as bcrypt from 'bcrypt';

let dummy: Promise<string> | undefined;

/**
 * The hash of a password nobody knows, made once with the settings every
 * password is stored with. A sign-in that finds no account compares against
 * it, so it takes as long as one that does (TD-010).
 */
export function dummyPasswordHash(): Promise<string> {
  dummy ??= argon2.hash(randomBytes(16).toString('hex'));
  return dummy;
}

/**
 * Whether a password is the one behind a stored hash. Any format that is not
 * a known hash, and any hash that cannot be read, is a no: never a comparison
 * of plain text.
 */
export async function passwordMatches(
  storedHash: string | null | undefined,
  password: string,
): Promise<boolean> {
  if (!storedHash) return false;
  try {
    if (storedHash.startsWith('$argon2')) {
      return await argon2.verify(storedHash, password);
    }
    if (/^\$2[aby]\$/.test(storedHash)) {
      return await bcrypt.compare(password, storedHash);
    }
    return false;
  } catch {
    return false;
  }
}
