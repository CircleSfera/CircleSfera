import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

let dummy: Promise<string> | undefined;

/**
 * Passwords, with argon2id. An object, so a test can watch which hash a
 * sign-in compares against.
 */
export const passwords = {
  /** Whether a new password is long enough, counted in characters. */
  acceptable(password: string): boolean {
    const length = [...password].length;
    return length >= PASSWORD_MIN_LENGTH && length <= PASSWORD_MAX_LENGTH;
  },

  hash(password: string): Promise<string> {
    return argon2.hash(password, { type: argon2.argon2id });
  },

  /** A malformed stored hash is a wrong password, never an error. */
  async matches(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password);
    } catch {
      return false;
    }
  },

  /**
   * The hash of a password nobody knows, made once. A sign-in for nobody
   * compares against it, so it takes as long as one for an agent.
   */
  dummyHash(): Promise<string> {
    dummy ??= passwords.hash(randomBytes(16).toString('hex'));
    return dummy;
  },
};
