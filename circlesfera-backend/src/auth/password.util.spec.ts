import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as argon2 from 'argon2';
import * as bcrypt from 'bcrypt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  dummyPasswordHash,
  hashPassword,
  PASSWORD_HASH_OPTIONS,
  passwordMatches,
  spendPasswordCheck,
} from './password.util.js';

// Watched, to see the settings a hash is made with and which hash a check
// is made against.
vi.mock('argon2', async (actual) => {
  const real = await actual<typeof import('argon2')>();
  return { ...real, hash: vi.fn(real.hash), verify: vi.fn(real.verify) };
});

beforeEach(() => {
  vi.clearAllMocks();
});

// The algorithm, version and cost a hash was made with: `argon2id$v=19$m=..`.
const settingsOf = (hash: string) => hash.split('$').slice(1, 4).join('$');

describe('hashPassword', () => {
  it('makes every stored password with the one set of settings', async () => {
    const hash = await hashPassword('Correct-Horse-1');
    expect(vi.mocked(argon2.hash)).toHaveBeenCalledWith(
      'Correct-Horse-1',
      PASSWORD_HASH_OPTIONS,
    );
    expect(settingsOf(hash)).toBe('argon2id$v=19$m=65536,t=3,p=4');
  });

  // Signing up, resetting a password, a Profile's own sign-in and the move
  // off bcrypt all store a password: none may pick settings of its own, or
  // the hash a sign-in for nobody checks would cost something else.
  it('is the only way a password is hashed in the auth module', () => {
    const sources = (
      readdirSync(import.meta.dirname, {
        recursive: true,
      }) as string[]
    ).filter(
      (file) =>
        file.endsWith('.ts') &&
        !file.endsWith('.spec.ts') &&
        file !== 'password.util.ts',
    );
    expect(sources).toContain('passwords.service.ts');
    expect(sources).toContain(join('sign-ins', 'sign-ins.service.ts'));
    for (const file of sources) {
      const source = readFileSync(join(import.meta.dirname, file), 'utf8');
      expect(source, `${file} hashes a password itself`).not.toMatch(
        /argon2\s*\.\s*hash\s*\(/,
      );
    }
  });
});

describe('dummyPasswordHash', () => {
  it('is an argon2id hash, made once, that a guess does not match', async () => {
    const hash = await dummyPasswordHash();
    expect(hash).toMatch(/^\$argon2id\$/);
    expect(await dummyPasswordHash()).toBe(hash);
    await expect(passwordMatches(hash, 'Correct-Horse-1')).resolves.toBe(false);
  });

  it('costs what a stored password costs, so checking it takes as long', async () => {
    expect(settingsOf(await dummyPasswordHash())).toBe(
      settingsOf(await hashPassword('Correct-Horse-1')),
    );
  });

  it('tries again after failing to make the hash, never keeping the failure', async () => {
    vi.resetModules();
    const fresh = await import('./password.util.js');
    const hash = vi.mocked((await import('argon2')).hash);
    hash.mockRejectedValueOnce(new Error('out of memory'));

    await expect(fresh.dummyPasswordHash()).rejects.toThrow('out of memory');
    await expect(fresh.dummyPasswordHash()).resolves.toMatch(/^\$argon2id\$/);
  });
});

describe('spendPasswordCheck', () => {
  it('checks the password once against the hash nobody knows', async () => {
    const dummy = await dummyPasswordHash();
    await spendPasswordCheck('Correct-Horse-1');
    expect(vi.mocked(argon2.verify).mock.calls).toEqual([
      [dummy, 'Correct-Horse-1'],
    ]);
  });

  it('never throws, even when the hash nobody knows cannot be made', async () => {
    vi.resetModules();
    const fresh = await import('./password.util.js');
    const hash = vi.mocked((await import('argon2')).hash);
    hash.mockRejectedValueOnce(new Error('out of memory'));

    await expect(fresh.spendPasswordCheck('Correct-Horse-1')).resolves.toBe(
      undefined,
    );
  });

  it('never throws when the check itself fails', async () => {
    vi.mocked(argon2.verify).mockRejectedValueOnce(new Error('bad hash'));
    await expect(spendPasswordCheck('Correct-Horse-1')).resolves.toBe(
      undefined,
    );
  });
});

describe('passwordMatches', () => {
  it('accepts the password behind an argon2 hash and refuses another', async () => {
    const hash = await argon2.hash('Correct-Horse-1');
    await expect(passwordMatches(hash, 'Correct-Horse-1')).resolves.toBe(true);
    await expect(passwordMatches(hash, 'correct-horse-1')).resolves.toBe(false);
  });

  it('accepts the password behind an old bcrypt hash and refuses another', async () => {
    const hash = await bcrypt.hash('Correct-Horse-1', 4);
    await expect(passwordMatches(hash, 'Correct-Horse-1')).resolves.toBe(true);
    await expect(passwordMatches(hash, 'nope')).resolves.toBe(false);
  });

  it.each([
    ['plain text stored as the password', 'Correct-Horse-1'],
    ['a hash that cannot be read', '$argon2id$broken'],
    ['nothing stored', null],
    ['an empty string', ''],
  ])('refuses %s, never comparing plain text', async (_case, stored) => {
    await expect(passwordMatches(stored, 'Correct-Horse-1')).resolves.toBe(
      false,
    );
  });
});
