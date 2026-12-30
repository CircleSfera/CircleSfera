import { describe, expect, it, vi } from 'vitest';
import { CryptoService } from '../../common/services/crypto.service.js';
import {
  newRecoveryCode,
  normalizeRecoveryCode,
  recoveryCodesLeft,
  replaceRecoveryCodes,
  takeRecoveryCodeOnce,
} from './recovery-codes.js';

const KEY = 'test-32-character-secret-key!!!!';
const NEXT_KEY = 'next-32-character-secret-key!!!!';
const cryptoWith = (values: Record<string, string>) =>
  new CryptoService({ get: (key: string) => values[key] } as never);

describe('recovery codes', () => {
  it('are two groups of five letters and digits, none that reads as another', () => {
    const codes = Array.from({ length: 400 }, newRecoveryCode);

    for (const code of codes) {
      expect(code).toMatch(/^[a-km-np-z2-9]{5}-[a-km-np-z2-9]{5}$/);
    }
    // Every one of the 32 characters comes up: fifty bits a code.
    expect(new Set(codes.join('').replaceAll('-', '')).size).toBe(32);
    expect(new Set(codes).size).toBe(400);
  });

  it.each(['abcde-23456', 'ABCDE-23456', ' abcde 23456 ', 'a-b-c-d-e23456'])(
    'are the same however they are typed: %s',
    (typed) => {
      expect(normalizeRecoveryCode(typed)).toBe('abcde23456');
    },
  );

  it('replace those of the sign-in: the old ones go before the new ones come', async () => {
    const order: string[] = [];
    const recoveryCode = {
      deleteMany: vi.fn(async () => order.push('deleted')),
      createMany: vi.fn(async () => order.push('created')),
    };

    const codes = await replaceRecoveryCodes(
      { recoveryCode } as never,
      cryptoWith({ ENCRYPTION_KEY: KEY }),
      'sign-in-1',
    );

    expect(order).toEqual(['deleted', 'created']);
    expect(recoveryCode.deleteMany).toHaveBeenCalledWith({
      where: { signInId: 'sign-in-1' },
    });
    // What is kept says no code.
    const kept = JSON.stringify(recoveryCode.createMany.mock.calls);
    expect(codes).toHaveLength(10);
    for (const code of codes) {
      expect(kept).not.toContain(code);
      expect(kept).not.toContain(normalizeRecoveryCode(code));
    }
  });

  it('are taken by the write that checks them, also when kept with the key before the one in use', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const before = cryptoWith({ ENCRYPTION_KEY: KEY });
    const now = cryptoWith({
      ENCRYPTION_KEY: NEXT_KEY,
      ENCRYPTION_KEY_LEGACY: KEY,
    });

    await expect(
      takeRecoveryCodeOnce(
        { recoveryCode: { updateMany } } as never,
        now,
        'sign-in-1',
        'ABCDE 23456',
      ),
    ).resolves.toBe(true);

    expect(updateMany.mock.calls).toEqual([
      [
        {
          where: {
            signInId: 'sign-in-1',
            codeHash: {
              in: [
                now.fingerprint('recovery-code', 'abcde23456'),
                before.fingerprint('recovery-code', 'abcde23456'),
              ],
            },
            usedAt: null,
          },
          data: { usedAt: expect.any(Date) },
        },
      ],
    ]);
  });

  it('are not taken when the write matched none', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });

    await expect(
      takeRecoveryCodeOnce(
        { recoveryCode: { updateMany } } as never,
        cryptoWith({ ENCRYPTION_KEY: KEY }),
        'sign-in-1',
        'abcde-23456',
      ),
    ).resolves.toBe(false);
  });

  it('are counted while unused', async () => {
    const count = vi.fn().mockResolvedValue(3);

    await expect(
      recoveryCodesLeft({ recoveryCode: { count } } as never, 'sign-in-1'),
    ).resolves.toBe(3);
    expect(count).toHaveBeenCalledWith({
      where: { signInId: 'sign-in-1', usedAt: null },
    });
  });
});
