// Encrypts with a new ENCRYPTION_KEY everything the database keeps with the
// one before (stored-ciphertexts.ts): messages, the authenticator secrets of
// people and of staff, and the numbers and documents of companies. The app
// reads both while ENCRYPTION_KEY_LEGACY holds the key before, so it is run
// with the app up. Safe to run again. In this order:
// 1. Deploy the app with the new key in ENCRYPTION_KEY and the one before in
//    ENCRYPTION_KEY_LEGACY. Before that, the app could not read what this
//    script writes.
// 2. Take a backup of the database.
// 3. Run this script until it says that nothing is left with the key before.
// 4. Only then deploy without ENCRYPTION_KEY_LEGACY.
// What is kept as a fingerprint cannot be encrypted again: recovery codes made
// with the key before stop working when it is removed, and it still finds the
// proofs of answers about ads, so keep it in a safe place (crypto.service.ts).
// Usage (local, from circlesfera-backend/):
// ENCRYPTION_KEY_LEGACY='the key before' ENCRYPTION_KEY='the new key' \
// DATABASE_URL='postgresql://...' \
// Npx tsx src/scripts/reencrypt-messages.ts [--dry-run]
// Usage (production container, after the build):
// Docker compose -f docker-compose.prod.yml exec backend \
// Node dist/scripts/reencrypt-messages.js [--dry-run]
// It prints counts and, on failure, only the kind of the error
// (script-failure.ts), never an id or a value. It ends with code 2 when
// something opens with neither key.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import pkg from 'pg';
import { CryptoService } from '../common/services/crypto.service.js';
import { describeFailure, ScriptError } from './script-failure.js';
import {
  type ReencryptCounts,
  reencryptColumn,
  STORED_CIPHERTEXTS,
  whatIsLeft,
} from './stored-ciphertexts.js';

const { Pool } = pkg;

async function main() {
  const legacySecret = process.env.ENCRYPTION_KEY_LEGACY;
  const newSecret = process.env.ENCRYPTION_KEY;
  const databaseUrl = process.env.DATABASE_URL;
  if (!newSecret || newSecret.length < 32) {
    throw new ScriptError('ENCRYPTION_KEY must be set and at least 32 chars');
  }
  if (!legacySecret || legacySecret.length < 32) {
    throw new ScriptError(
      'ENCRYPTION_KEY_LEGACY, the key before, must be set and at least 32 chars',
    );
  }
  if (legacySecret === newSecret) {
    throw new ScriptError(
      'ENCRYPTION_KEY_LEGACY and ENCRYPTION_KEY must differ',
    );
  }
  if (!databaseUrl) throw new ScriptError('DATABASE_URL must be set');

  const dryRun = process.argv.includes('--dry-run');
  const oldKey = CryptoService.deriveKey(legacySecret);
  const newKey = CryptoService.deriveKey(newSecret);
  const pool = new Pool({ connectionString: databaseUrl });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  try {
    const all: ReencryptCounts[] = [];
    for (const stored of STORED_CIPHERTEXTS) {
      const counts = await reencryptColumn(prisma, stored, oldKey, newKey, {
        dryRun,
      });
      all.push(counts);
      console.log(
        `${dryRun ? '[dry-run] ' : ''}${stored.name}: ${Object.entries(counts)
          .map(([what, count]) => `${what}=${count}`)
          .join(' ')}`,
      );
    }
    const codes = await prisma.recoveryCode.count({ where: { usedAt: null } });
    console.log(
      `Recovery codes not used: ${codes}. Those made with the key before stop working when it is removed: their owners need new ones first.`,
    );
    const left = whatIsLeft(all);
    console.log(left.says);
    if (left.unreadable) process.exitCode = 2;
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(`Failed: ${describeFailure(err)}`);
  process.exit(1);
});
