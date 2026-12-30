import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CryptoService } from '../../common/services/crypto.service.js';
import { reencryptAppSecrets } from './reencrypt-app-secrets.js';

const oldKey = CryptoService.deriveKey('the-key-of-before-32-characters!!');
const newKey = CryptoService.deriveKey('the-key-of-now-of-32-characters!!');
const otherKey = CryptoService.deriveKey('a-key-of-nobody-32-characters!!!!');

describe('reencryptAppSecrets', () => {
  let held: Map<string, string | null>;
  const updateMany = vi.fn(
    async ({ where, data }: Record<string, Record<string, string>>) => {
      if (held.get(where.id) !== where.twoFactorSecret) return { count: 0 };
      held.set(where.id, data.twoFactorSecret);
      return { count: 1 };
    },
  );
  const prisma = {
    signIn: {
      findMany: vi.fn(async ({ where, take }) =>
        [...held]
          .filter(([id, secret]) => secret && id > (where.id?.gt ?? ''))
          .slice(0, take)
          .map(([id, twoFactorSecret]) => ({ id, twoFactorSecret })),
      ),
      updateMany,
    },
  };
  const run = (options?: { dryRun?: boolean; batch?: number }) =>
    reencryptAppSecrets(prisma as never, oldKey, newKey, options);

  beforeEach(() => {
    vi.clearAllMocks();
    held = new Map([
      ['a', CryptoService.encryptWithKey('SECRET-A', oldKey)],
      ['b', null],
      ['c', CryptoService.encryptWithKey('SECRET-C', newKey)],
      ['d', 'PLAIN-SECRET'],
      ['e', CryptoService.encryptWithKey('SECRET-E', oldKey)],
      ['f', CryptoService.encryptWithKey('SECRET-F', otherKey)],
    ]);
  });

  it('leaves every secret of the key before readable with the new one, and touches no other', async () => {
    const before = new Map(held);

    await expect(run({ batch: 2 })).resolves.toEqual({
      scanned: 5,
      updated: 2,
      alreadyCurrent: 1,
      notCiphertext: 1,
      failed: 1,
    });

    for (const [id, secret] of [
      ['a', 'SECRET-A'],
      ['e', 'SECRET-E'],
    ]) {
      expect(CryptoService.decryptWithKey(held.get(id) ?? '', newKey)).toBe(
        secret,
      );
    }
    for (const id of ['b', 'c', 'd', 'f']) {
      expect(held.get(id)).toBe(before.get(id));
    }
    // Again, there is nothing left to do.
    await expect(run()).resolves.toMatchObject({
      updated: 0,
      alreadyCurrent: 3,
    });
  });

  it('only counts in a dry run', async () => {
    await expect(run({ dryRun: true })).resolves.toMatchObject({ updated: 2 });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('does not write over a secret that changed since it was read', async () => {
    prisma.signIn.findMany.mockImplementationOnce(async () => {
      const read = [{ id: 'a', twoFactorSecret: held.get('a') ?? null }];
      held = new Map([['a', 'set up again']]);
      return read as never;
    });

    await expect(run()).resolves.toMatchObject({ scanned: 1, updated: 0 });
    expect(held.get('a')).toBe('set up again');
  });
});
