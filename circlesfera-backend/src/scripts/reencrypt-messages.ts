// Re-encrypt Message.content and the secrets of the authenticator apps
// (SignIn.twoFactorSecret) from a legacy ENCRYPTION_KEY to a new one. Recovery
// codes are kept as fingerprints and cannot be: those made with the legacy key
// work only while it is set.
// Usage (local, from circlesfera-backend/):
// ENCRYPTION_KEY_LEGACY='default-secret-key-32-chars-long!' \
// ENCRYPTION_KEY='your-new-32+-char-secret................' \
// DATABASE_URL='postgresql://...' \
// Npx tsx src/scripts/reencrypt-messages.ts [--dry-run]
// Usage (production container, after the build):
// Docker compose -f docker-compose.prod.yml exec backend \
// Node dist/scripts/reencrypt-messages.js [--dry-run]
// If ENCRYPTION_KEY_LEGACY is omitted, the historical insecure default is used.
// ALWAYS take a DB backup before running without --dry-run.
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import pkg from 'pg';
import { reencryptAppSecrets } from '../auth/two-factor/reencrypt-app-secrets.js';
import {
  CryptoService,
  LEGACY_DEFAULT_ENCRYPTION_KEY,
} from '../common/services/crypto.service.js';

const { Pool } = pkg;

const dryRun = process.argv.includes('--dry-run');
const batchSize = 200;

async function main() {
  const legacySecret =
    process.env.ENCRYPTION_KEY_LEGACY || LEGACY_DEFAULT_ENCRYPTION_KEY;
  const newSecret = process.env.ENCRYPTION_KEY;
  const databaseUrl = process.env.DATABASE_URL;

  if (!newSecret || newSecret.length < 32) {
    throw new Error('ENCRYPTION_KEY (new) must be set and at least 32 chars');
  }
  if (legacySecret === newSecret) {
    throw new Error('ENCRYPTION_KEY_LEGACY and ENCRYPTION_KEY must differ');
  }
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be set');
  }

  const oldKey = CryptoService.deriveKey(legacySecret);
  const newKey = CryptoService.deriveKey(newSecret);
  const pool = new Pool({ connectionString: databaseUrl });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

  let cursor: string | undefined;
  let scanned = 0;
  let updated = 0;
  let alreadyCurrent = 0;
  let notCiphertext = 0;
  let failed = 0;

  console.log(
    dryRun
      ? '[dry-run] Scanning messages…'
      : 'Re-encrypting messages… (backup first!)',
  );

  try {
    for (;;) {
      const messages = await prisma.message.findMany({
        take: batchSize,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        orderBy: { id: 'asc' },
        select: { id: true, content: true },
      });

      if (messages.length === 0) break;

      for (const msg of messages) {
        scanned++;
        cursor = msg.id;
        if (!msg.content?.includes(':')) {
          notCiphertext++;
          continue;
        }

        try {
          const plaintext = CryptoService.decryptWithKey(msg.content, oldKey);
          const reencrypted = CryptoService.encryptWithKey(plaintext, newKey);
          if (!dryRun) {
            await prisma.message.update({
              where: { id: msg.id },
              data: { content: reencrypted },
            });
          }
          updated++;
          continue;
        } catch {
          // Try current key below
        }

        try {
          CryptoService.decryptWithKey(msg.content, newKey);
          alreadyCurrent++;
        } catch {
          failed++;
        }
      }

      console.log(
        `… scanned=${scanned} updated=${updated} already_current=${alreadyCurrent} not_ciphertext=${notCiphertext} decrypt_miss=${failed}`,
      );
    }

    const secrets = await reencryptAppSecrets(prisma, oldKey, newKey, {
      dryRun,
      batch: batchSize,
    });
    console.log(
      `Authenticator secrets: scanned=${secrets.scanned} updated=${secrets.updated} already_current=${secrets.alreadyCurrent} not_ciphertext=${secrets.notCiphertext} decrypt_miss=${secrets.failed}`,
    );
    if (secrets.failed > 0) {
      console.error(
        `WARNING: ${secrets.failed} authenticator secret(s) decrypt with neither ENCRYPTION_KEY_LEGACY nor ENCRYPTION_KEY.`,
      );
      process.exitCode = 2;
    }
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }

  console.log(
    `Done. scanned=${scanned} updated=${updated} already_current=${alreadyCurrent} not_ciphertext=${notCiphertext} decrypt_miss=${failed}`,
  );
  if (failed > 0) {
    console.error(
      `WARNING: ${failed} message(s) decrypt with neither ENCRYPTION_KEY_LEGACY nor ENCRYPTION_KEY.`,
    );
    process.exitCode = 2;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
