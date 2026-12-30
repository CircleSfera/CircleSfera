import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CryptoService } from '../common/services/crypto.service.js';
import {
  reencryptColumn,
  STORED_CIPHERTEXTS,
  whatIsLeft,
} from './stored-ciphertexts.js';

const oldKey = CryptoService.deriveKey('the-key-of-before-32-characters!!');
const newKey = CryptoService.deriveKey('the-key-of-now-of-32-characters!!');
const otherKey = CryptoService.deriveKey('a-key-of-nobody-32-characters!!!!');
const SRC = join(import.meta.dirname, '..');

describe('what the database keeps encrypted', () => {
  // A new use of the encryption that nobody writes down here would be lost
  // the day the key is changed.
  it('names every file that encrypts something to keep it', () => {
    const encrypting = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .map((file) => relative(SRC, join(SRC, file)).replaceAll('\\', '/'))
      .filter(
        (file) =>
          file.endsWith('.ts') &&
          !file.endsWith('.spec.ts') &&
          !file.startsWith('scripts/'),
      )
      .filter((file) =>
        /\.encrypt(WithKey)?\(/.test(readFileSync(join(SRC, file), 'utf8')),
      );
    const named = new Set(STORED_CIPHERTEXTS.flatMap((s) => s.writtenBy));

    expect(encrypting.sort()).toEqual([...named].sort());
  });

  it('names columns the schema has', () => {
    const schema = readFileSync(join(SRC, '../prisma/schema.prisma'), 'utf8');
    for (const { model, column } of STORED_CIPHERTEXTS) {
      const name = model[0].toUpperCase() + model.slice(1);
      const body = schema.match(
        new RegExp(`^model ${name} \\{\\r?\\n([\\s\\S]*?)^\\}`, 'm'),
      )?.[1];
      expect(body, name).toMatch(new RegExp(`^  ${column} +String`, 'm'));
    }
  });
});

describe('reencryptColumn', () => {
  const secrets = STORED_CIPHERTEXTS.find((s) => s.model === 'signIn');
  let held: Map<string, string | null>;
  // When each row last changed.
  let dates: Map<string, string>;
  const updateMany = vi.fn(
    async ({ where, data }: Record<string, Record<string, string>>) => {
      if (
        held.get(where.id) !== where.twoFactorSecret ||
        dates.get(where.id) !== where.updatedAt
      ) {
        return { count: 0 };
      }
      held.set(where.id, data.twoFactorSecret);
      dates.set(where.id, data.updatedAt);
      return { count: 1 };
    },
  );
  const findMany = vi.fn(async ({ where, take }) =>
    [...held]
      .filter(([id, secret]) => secret && id > (where.id?.gt ?? ''))
      .slice(0, take)
      .map(([id, twoFactorSecret]) => ({
        id,
        twoFactorSecret,
        updatedAt: dates.get(id),
      })),
  );
  const run = (options?: { dryRun?: boolean }) =>
    reencryptColumn(
      { signIn: { findMany, updateMany } } as never,
      { ...(secrets as never as object), batch: 2 } as never,
      oldKey,
      newKey,
      options,
    );

  beforeEach(() => {
    vi.clearAllMocks();
    held = new Map([
      ['a', CryptoService.encryptWithKey('SECRET-A', oldKey)],
      ['b', null],
      ['c', CryptoService.encryptWithKey('SECRET-C', newKey)],
      ['d', 'plain, from before: it has colons'],
      ['e', CryptoService.encryptWithKey('SECRET-E', oldKey)],
      ['f', CryptoService.encryptWithKey('SECRET-F', otherKey)],
    ]);
    dates = new Map([...held.keys()].map((id) => [id, `changed-${id}`]));
  });

  it('leaves everything of the key before readable with the new one, and touches nothing else', async () => {
    const before = new Map(held);
    const datesBefore = new Map(dates);

    await expect(run()).resolves.toEqual({
      scanned: 5,
      updated: 2,
      alreadyCurrent: 1,
      notCiphertext: 1,
      changedMeanwhile: 0,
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
    // From the date of the last change some rows are deleted.
    expect(dates).toEqual(datesBefore);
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

  it('does not write over what changed since it was read', async () => {
    findMany.mockImplementationOnce(async () => {
      const read = [
        {
          id: 'a',
          twoFactorSecret: held.get('a') ?? null,
          updatedAt: dates.get('a'),
        },
      ];
      held = new Map([['a', 'set up again']]);
      return read;
    });

    await expect(run()).resolves.toMatchObject({
      scanned: 1,
      updated: 0,
      changedMeanwhile: 1,
    });
    expect(held.get('a')).toBe('set up again');
  });

  it('leaves for the next run a row that changed in anything else, with its new date', async () => {
    held = new Map([['a', held.get('a') ?? null]]);
    findMany.mockImplementationOnce(async () => {
      const read = [
        {
          id: 'a',
          twoFactorSecret: held.get('a') ?? null,
          updatedAt: dates.get('a'),
        },
      ];
      dates.set('a', 'a moment ago');
      return read;
    });

    await expect(run()).resolves.toMatchObject({
      updated: 0,
      changedMeanwhile: 1,
    });
    expect(dates.get('a')).toBe('a moment ago');
    await expect(run()).resolves.toMatchObject({ updated: 1 });
  });
});

describe('whatIsLeft', () => {
  const none = {
    scanned: 4,
    updated: 0,
    alreadyCurrent: 3,
    notCiphertext: 1,
    changedMeanwhile: 0,
    failed: 0,
  };

  it('says that nothing is left only after a run with nothing to write', () => {
    expect(whatIsLeft([none, none]).says).toMatch(/^Nothing .* is left/);
    for (const what of ['updated', 'changedMeanwhile'] as const) {
      expect(whatIsLeft([none, { ...none, [what]: 1 }])).toEqual({
        says: 'Not finished: run it again. Do not remove the key before.',
        unreadable: false,
      });
    }
  });

  it('warns of what opens with neither key before anything else', () => {
    const left = whatIsLeft([{ ...none, updated: 2, failed: 1 }, none]);
    expect(left.unreadable).toBe(true);
    expect(left.says).toMatch(/^WARNING: 1 value\(s\) open with neither key/);
  });
});
