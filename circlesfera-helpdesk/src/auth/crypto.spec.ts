import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { passwords } from './passwords.js';
import { optionalStringField, stringField } from './request-body.js';
import { openSecret, sealSecret } from './secret-box.js';
import {
  newRecoveryCode,
  newToken,
  normalizeRecoveryCode,
  recoveryCodeHash,
  tokenHash,
} from './tokens.js';

describe('the secret box (AES-256-GCM)', () => {
  const key = randomBytes(32);

  it('opens what it sealed, and seals the same secret differently each time', () => {
    const first = sealSecret(key, 'JBSWY3DPEHPK3PXP');
    const second = sealSecret(key, 'JBSWY3DPEHPK3PXP');

    expect(openSecret(key, first)).toBe('JBSWY3DPEHPK3PXP');
    expect(first).not.toBe(second);
    expect(first).not.toContain('JBSWY3DPEHPK3PXP');
    expect(first.startsWith('v1.')).toBe(true);
  });

  it('refuses a sealed secret that was changed', () => {
    const [version, iv, tag, ciphertext] = sealSecret(key, 'secret').split('.');
    const flipped = Buffer.from(ciphertext, 'base64');
    flipped[0] ^= 1;

    expect(() =>
      openSecret(key, [version, iv, tag, flipped.toString('base64')].join('.')),
    ).toThrow();
  });

  it('refuses another key', () => {
    expect(() =>
      openSecret(randomBytes(32), sealSecret(key, 'secret')),
    ).toThrow();
  });

  it('refuses what is not a sealed secret', () => {
    expect(() => openSecret(key, 'JBSWY3DPEHPK3PXP')).toThrow(
      'Not a sealed secret',
    );
    expect(() => openSecret(key, 'v2.a.b.c')).toThrow('Not a sealed secret');
  });
});

describe('tokens', () => {
  it('are 32 random bytes, kept as their SHA-256', () => {
    const token = newToken();

    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(newToken()).not.toBe(token);
    expect(tokenHash(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash(token)).toBe(tokenHash(token));
  });

  it('make recovery codes that read without ambiguity', () => {
    const codes = Array.from({ length: 200 }, newRecoveryCode);

    for (const code of codes) {
      expect(code).toMatch(/^[a-km-np-z2-9]{5}-[a-km-np-z2-9]{5}$/);
    }
    expect(new Set(codes).size).toBe(200);
    expect(normalizeRecoveryCode(' ABCDE-fgh23 ')).toBe('abcdefgh23');
  });

  it('keep a recovery code as its HMAC under a server key, not a bare SHA-256', () => {
    const key = randomBytes(32);
    const code = 'abcde-fgh23';

    const kept = recoveryCodeHash(key, code);

    expect(kept).toMatch(/^[0-9a-f]{64}$/);
    expect(recoveryCodeHash(key, ' ABCDEFGH23')).toBe(kept);
    expect(kept).not.toBe(tokenHash('abcdefgh23'));
    expect(recoveryCodeHash(randomBytes(32), code)).not.toBe(kept);
  });
});

describe('passwords', () => {
  it('hash with argon2id and compare', async () => {
    const hash = await passwords.hash('a long enough password');

    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await passwords.matches(hash, 'a long enough password')).toBe(true);
    expect(await passwords.matches(hash, 'another password')).toBe(false);
  });

  it('read a malformed stored hash as a wrong password', async () => {
    expect(await passwords.matches('not-a-hash', 'whatever')).toBe(false);
  });

  it('make the dummy hash once', async () => {
    expect(await passwords.dummyHash()).toBe(await passwords.dummyHash());
  });
});

describe('request bodies', () => {
  it('take a string field and refuse anything else', () => {
    expect(stringField({ a: 'x' }, 'a', 5)).toBe('x');
    for (const body of [
      null,
      'text',
      7,
      {},
      { a: 1 },
      { a: '' },
      { a: '123456' },
    ]) {
      expect(() => stringField(body, 'a', 5)).toThrow();
    }
    expect(optionalStringField({}, 'a', 5)).toBeUndefined();
    expect(optionalStringField(null, 'a', 5)).toBeUndefined();
  });
});
