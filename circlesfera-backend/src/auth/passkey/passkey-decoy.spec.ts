import { describe, expect, it } from 'vitest';
import {
  DECOY_MAX_CREDENTIALS,
  DECOY_PLATFORM,
  DECOY_SECURITY_KEY,
  type DecoyCredential,
  decoyCredentials,
} from './passkey-decoy.js';

const key = Buffer.alloc(32, 7);
const lengthOf = (id: string) => Buffer.from(id, 'base64url').length;
// What a list of credentials shows of the passkeys behind it.
const shapeOf = (credentials: DecoyCredential[]) =>
  JSON.stringify(
    credentials.map(({ id, transports }) => [lengthOf(id), transports]),
  );
const decoys = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    decoyCredentials(key, `nobody-${i}@example.com`),
  );

describe('decoyCredentials', () => {
  it('is the same list for the same lookup key, and another for another', () => {
    const first = decoyCredentials(key, 'nobody@example.com');

    expect(decoyCredentials(key, 'nobody@example.com')).toEqual(first);
    expect(decoyCredentials(key, 'somebody@example.com')).not.toEqual(first);
    expect(
      decoyCredentials(Buffer.alloc(32, 8), 'nobody@example.com'),
    ).not.toEqual(first);
  });

  it('offers one to three credentials, one most often, each with its own id', () => {
    const counts = [0, 0, 0, 0];
    for (const list of decoys(5000)) {
      counts[list.length] += 1;
      expect(new Set(list.map(({ id }) => id)).size).toBe(list.length);
    }

    expect(counts[0]).toBe(0);
    expect(counts.length - 1).toBe(DECOY_MAX_CREDENTIALS);
    expect(counts[1]).toBeGreaterThan(counts[2]);
    expect(counts[2]).toBeGreaterThan(counts[3]);
    expect(counts[3]).toBeGreaterThan(0);
  });

  it('gives each credential the id length and the transports of one kind of passkey', () => {
    const kinds = [DECOY_PLATFORM, DECOY_SECURITY_KEY];
    const seen = { lengths: new Set<number>(), transports: new Set<string>() };
    for (const { id, type, transports } of decoys(2000).flat()) {
      const length = lengthOf(id);
      seen.lengths.add(length);
      seen.transports.add(JSON.stringify(transports));
      expect(type).toBe('public-key');
      expect(
        kinds.some(
          (kind) =>
            (kind.idLengths as readonly number[]).includes(length) &&
            kind.transports.some(
              (set) => JSON.stringify(set) === JSON.stringify(transports),
            ),
        ),
      ).toBe(true);
    }

    // Every length and every set of transports turns up.
    expect(seen.lengths.size).toBe(
      new Set([...DECOY_PLATFORM.idLengths, ...DECOY_SECURITY_KEY.idLengths])
        .size,
    );
    expect(seen.transports.size).toBe(
      DECOY_PLATFORM.transports.length + DECOY_SECURITY_KEY.transports.length,
    );
  });

  it.each([
    ['one iCloud Keychain passkey', [[20, ['hybrid', 'internal']]]],
    [
      'a Windows Hello passkey and a USB key',
      [
        [32, ['internal']],
        [64, ['usb']],
      ],
    ],
    [
      'three passkeys, one of them a key that reports no transport',
      [
        [16, ['hybrid', 'internal']],
        [48, []],
        [32, ['internal']],
      ],
    ],
  ])(
    'takes, for some lookup key, the shape of an account with %s',
    (_case, account) => {
      const wanted = JSON.stringify(account);
      let found = false;
      for (let i = 0; i < 400_000 && !found; i++) {
        found = shapeOf(decoyCredentials(key, `nobody-${i}`)) === wanted;
      }

      expect(found).toBe(true);
    },
  );
});
