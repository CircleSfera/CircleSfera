import type { PrismaClient } from '@prisma/client';
import { CryptoService } from '../common/services/crypto.service.js';

interface StoredCiphertext {
  /** What the script calls it when it prints its counts. */
  name: string;
  model:
    | 'message'
    | 'signIn'
    | 'adminIdentity'
    | 'companyVerification'
    | 'companyVerificationDocument';
  column: string;
  /** The files, under src/, that encrypt it. */
  writtenBy: string[];
  /** How many rows are read at once: few when each is large. */
  batch: number;
}

/**
 * Everything the database keeps encrypted with the server's encryption key.
 * What is not here can no longer be read once a key that was changed is
 * removed, so a spec fails when a file encrypts and is not named here.
 */
export const STORED_CIPHERTEXTS: readonly StoredCiphertext[] = [
  {
    name: 'messages',
    model: 'message',
    column: 'content',
    writtenBy: [
      'chat/use-cases/messages/edit-message.use-case.ts',
      'chat/use-cases/messages/send-message.use-case.ts',
    ],
    batch: 200,
  },
  {
    name: 'authenticator secrets of people',
    model: 'signIn',
    column: 'twoFactorSecret',
    writtenBy: [
      'auth/auth.service.ts',
      'auth/two-factor/two-factor.service.ts',
    ],
    batch: 200,
  },
  {
    name: 'authenticator secrets of staff',
    model: 'adminIdentity',
    column: 'totpSecret',
    writtenBy: [
      'admin-auth/admin-own-account.service.ts',
      'admin-auth/admin-set-up.service.ts',
      'admin-auth/admin-sign-in.service.ts',
    ],
    batch: 200,
  },
  {
    name: 'tax numbers of companies',
    model: 'companyVerification',
    column: 'taxId',
    writtenBy: ['company-verification/company-numbers.ts'],
    batch: 200,
  },
  {
    name: 'registration numbers of companies',
    model: 'companyVerification',
    column: 'registrationNumber',
    writtenBy: ['company-verification/company-numbers.ts'],
    batch: 200,
  },
  {
    name: 'documents of companies',
    model: 'companyVerificationDocument',
    column: 'content',
    writtenBy: ['company-verification/company-verification.service.ts'],
    batch: 5,
  },
];

export interface ReencryptCounts {
  scanned: number;
  /** Encrypted with the new key now, or to be in a dry run. */
  updated: number;
  alreadyCurrent: number;
  /** Kept from before it was encrypted: the app reads it as it is. */
  notCiphertext: number;
  /** Changed or deleted by somebody else after it was read: run again. */
  changedMeanwhile: number;
  /** Neither key opens it. */
  failed: number;
}

/**
 * What a run says of the key before. It may be removed only after a run that
 * had nothing to write: one that wrote, or met a row that somebody was
 * changing, does not know that nothing is left with it.
 */
export function whatIsLeft(all: readonly ReencryptCounts[]): {
  says: string;
  unreadable: boolean;
} {
  const sum = (what: keyof ReencryptCounts) =>
    all.reduce((total, counts) => total + counts[what], 0);
  const failed = sum('failed');
  if (failed > 0) {
    return {
      says: `WARNING: ${failed} value(s) open with neither key. Do not remove the key before.`,
      unreadable: true,
    };
  }
  return {
    says:
      sum('updated') + sum('changedMeanwhile') > 0
        ? 'Not finished: run it again. Do not remove the key before.'
        : 'Nothing that can be encrypted again is left with the key before.',
    unreadable: false,
  };
}

type Row = { id: string; updatedAt?: Date } & Record<string, unknown>;
// The two calls made of a model, whichever it is.
interface Store {
  findMany(args: object): Promise<Row[]>;
  updateMany(args: object): Promise<{ count: number }>;
}

// Hex IV, hex tag and hex text, as CryptoService writes them.
const CIPHERTEXT = /^[0-9a-f]{32}:[0-9a-f]{32}:[0-9a-f]*$/;

function open(value: string, key: Buffer): string | null {
  try {
    return CryptoService.decryptWithKey(value, key);
  } catch {
    return null;
  }
}

/**
 * Encrypts with the new key what one column keeps with the one before. A
 * value is written only while its row is still as it was read, so what people
 * change meanwhile stays as they left it. The row keeps the date of its last
 * change, from which some are deleted. Safe to run again.
 */
export async function reencryptColumn(
  prisma: PrismaClient,
  { model, column, batch }: StoredCiphertext,
  oldKey: Buffer,
  newKey: Buffer,
  { dryRun = false } = {},
): Promise<ReencryptCounts> {
  const store = prisma[model] as unknown as Store;
  // The one of the five that is written once has no date of a change.
  const dated = model !== 'companyVerificationDocument';
  const counts: ReencryptCounts = {
    scanned: 0,
    updated: 0,
    alreadyCurrent: 0,
    notCiphertext: 0,
    changedMeanwhile: 0,
    failed: 0,
  };
  // After the last id seen, not from a cursor row: a row deleted between two
  // batches would end the run early.
  let lastId: string | undefined;
  for (;;) {
    const rows = await store.findMany({
      // Neither empty nor null, whether or not the column may be null.
      where: { ...(lastId && { id: { gt: lastId } }), [column]: { not: '' } },
      select: { id: true, [column]: true, ...(dated && { updatedAt: true }) },
      orderBy: { id: 'asc' },
      take: batch,
    });
    if (rows.length === 0) return counts;
    for (const row of rows) {
      lastId = row.id;
      counts.scanned++;
      const kept = row[column] as string;
      const date = dated && { updatedAt: row.updatedAt };
      if (!CIPHERTEXT.test(kept)) {
        counts.notCiphertext++;
        continue;
      }
      const text = open(kept, oldKey);
      if (text === null) {
        if (open(kept, newKey) === null) counts.failed++;
        else counts.alreadyCurrent++;
        continue;
      }
      if (!dryRun) {
        const { count } = await store.updateMany({
          where: { id: row.id, [column]: kept, ...date },
          data: {
            [column]: CryptoService.encryptWithKey(text, newKey),
            ...date,
          },
        });
        if (count === 0) {
          counts.changedMeanwhile++;
          continue;
        }
      }
      counts.updated++;
    }
  }
}
