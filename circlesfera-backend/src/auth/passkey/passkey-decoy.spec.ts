import { describe, expect, it } from 'vitest';
import { MAX_PASSKEYS_PER_SIGN_IN } from './passkey.service.js';
import {
  DECOY_ID_BYTES,
  DECOY_MAX_CREDENTIALS,
  DECOY_PLATFORM,
  DECOY_SECURITY_KEY,
  DECOY_TRANSPORTS,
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
// Every set of transports registration can store, none included, each in
// the order browsers list them.
const everyTransportSet = Array.from({ length: 32 }, (_, mask) =>
  JSON.stringify(DECOY_TRANSPORTS.filter((_, bit) => mask & (1 << bit))),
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

  it('offers one to as many credentials as a sign-in may hold, one most often, each with its own id', () => {
    expect(DECOY_MAX_CREDENTIALS).toBe(MAX_PASSKEYS_PER_SIGN_IN);
    const counts = new Array(DECOY_MAX_CREDENTIALS + 1).fill(0);
    for (const list of decoys(10_000)) {
      counts[list.length] += 1;
      expect(new Set(list.map(({ id }) => id)).size).toBe(list.length);
    }

    expect(counts[0]).toBe(0);
    for (let n = 1; n < DECOY_MAX_CREDENTIALS; n++) {
      expect(counts[n]).toBeGreaterThan(counts[n + 1]);
    }
    expect(counts[DECOY_MAX_CREDENTIALS]).toBeGreaterThan(0);
  });

  it('gives each credential an id length and transports registration can store, of every kind', () => {
    const lengths = new Set<number>();
    const transportSets = new Set<string>();
    let common = 0;
    let all = 0;
    for (const { id, type, transports } of decoys(10_000).flat()) {
      const length = lengthOf(id);
      all += 1;
      lengths.add(length);
      transportSets.add(JSON.stringify(transports));
      expect(type).toBe('public-key');
      expect(length).toBeGreaterThanOrEqual(DECOY_ID_BYTES.min);
      expect(length).toBeLessThanOrEqual(DECOY_ID_BYTES.max);
      expect(everyTransportSet).toContain(JSON.stringify(transports));
      const ofCommonKind = [DECOY_PLATFORM, DECOY_SECURITY_KEY].some(
        (kind) =>
          (kind.idLengths as readonly number[]).includes(length) &&
          kind.transports.some(
            (set) => JSON.stringify(set) === JSON.stringify(transports),
          ),
      );
      if (ofCommonKind) common += 1;
    }

    // Mostly of the common kinds; the rest spread over everything else.
    expect(common / all).toBeGreaterThan(0.85);
    expect([...transportSets].sort()).toEqual([...everyTransportSet].sort());
    expect(lengths.size).toBeGreaterThan(500);
    expect(Math.max(...lengths)).toBeGreaterThan(1000);
  });

  // The first lookup key, of nobody-0, nobody-1, ..., whose decoy has the
  // account's shape, found once by searching: searching in the test took
  // up to 166,017 HMACs, past the test timeout on a slow runner. A change
  // to how decoys are drawn moves these keys; search again then.
  it.each([
    [
      'one iCloud Keychain passkey',
      'nobody-16',
      [[20, ['hybrid', 'internal']]],
    ],
    [
      'a Windows Hello passkey and a USB key',
      'nobody-8358',
      [
        [32, ['internal']],
        [64, ['usb']],
      ],
    ],
    [
      'three passkeys, one of them a key that reports no transport',
      'nobody-166016',
      [
        [16, ['hybrid', 'internal']],
        [48, []],
        [32, ['internal']],
      ],
    ],
  ])(
    'takes, for some lookup key, the shape of an account with %s',
    (_case, lookupKey, account) => {
      expect(shapeOf(decoyCredentials(key, lookupKey))).toBe(
        JSON.stringify(account),
      );
    },
  );
});
