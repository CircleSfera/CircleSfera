// Encrypts the VAT, tax and registration numbers of company verifications
// stored before they were encrypted (company-numbers.ts). Until it runs the
// app reads both forms; afterwards none stays readable at rest. Safe to run
// again: a sealed number is never touched.
// Usage (local, from circlesfera-backend/):
// ENCRYPTION_KEY='…' DATABASE_URL='postgresql://...' \
// Npx tsx src/scripts/encrypt-company-numbers.ts [--dry-run]
// In production it is run by the "Ops — encrypt company numbers" workflow,
// compiled, from dist/scripts/ in the backend container; that workflow dumps
// the company_verifications table before a real run. Its log is public: the
// script prints the counts and, on failure, only the kind of the error
// (script-failure.ts), never an id or a number.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import pkg from 'pg';
import { CryptoService } from '../common/services/crypto.service.js';
import { sealStoredNumbers } from '../company-verification/company-numbers.js';
import { describeFailure, ScriptError } from './script-failure.js';

const { Pool } = pkg;

async function main() {
  const secret = process.env.ENCRYPTION_KEY;
  const databaseUrl = process.env.DATABASE_URL;
  if (!secret || secret.length < 32) {
    throw new ScriptError('ENCRYPTION_KEY must be set and at least 32 chars');
  }
  if (!databaseUrl) throw new ScriptError('DATABASE_URL must be set');
  const dryRun = process.argv.includes('--dry-run');
  const key = CryptoService.deriveKey(secret);
  const pool = new Pool({ connectionString: databaseUrl });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  try {
    const { scanned, sealed } = await sealStoredNumbers(
      prisma,
      { encrypt: (text) => CryptoService.encryptWithKey(text, key) },
      { dryRun },
    );
    console.log(
      `${dryRun ? '[dry-run] ' : ''}Done. scanned=${scanned} sealed=${sealed}`,
    );
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(`Failed: ${describeFailure(err)}`);
  process.exit(1);
});
