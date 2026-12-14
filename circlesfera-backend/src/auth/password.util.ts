import { randomBytes } from 'node:crypto';
import * as argon2 from 'argon2';
import * as bcrypt from 'bcrypt';

/**
 * The settings every password is stored with (argon2's own defaults, named).
 * Every password is hashed through hashPassword, and the hash a sign-in for
 * nobody checks is made with them too, so it costs what a real one costs.
 */
export const PASSWORD_HASH_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 4,
} as const;

/** The hash a password is stored as. */
export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, PASSWORD_HASH_OPTIONS);
}

let dummy: Promise<string> | undefined;

/**
 * The hash of a password nobody knows, made once with the settings every
 * password is stored with. A sign-in that finds no account compares against
 * it, so it takes as long as one that does (TD-010). A failure to make it is
 * not kept: the next call tries again.
 */
export function dummyPasswordHash(): Promise<string> {
  dummy ??= hashPassword(randomBytes(16).toString('hex')).catch(
    (error: unknown) => {
      dummy = undefined;
      throw error;
    },
  );
  return dummy;
}

/**
 * Spends on a password what checking it against a stored hash costs, for a
 * sign-in refused without that check: nobody to check it against, or a
 * stored hash that cannot be read. Never throws: the caller refuses with the
 * same answer as a wrong password, whatever happens here.
 */
export async function spendPasswordCheck(password: string): Promise<void> {
  try {
    await argon2.verify(await dummyPasswordHash(), password);
  } catch {
    // The refusal is the same without it.
  }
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
