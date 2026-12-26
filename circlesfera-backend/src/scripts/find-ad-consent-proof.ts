// Finds the proof of what a deleted account answered about its ads, for an
// authority or a judge who asks for it. Nothing in the product reads it.
// One with no option is an objection to ads chosen by context.
// The email is read from the standard input, so it stays out of the command
// line and its history; what is printed is personal data and goes only to who
// asked for it.
// Proofs made before the encryption key was last replaced need the one before
// it too (ENCRYPTION_KEY_LEGACY): it says with how many keys it looked.
// Usage, in the backend container:
// node dist/scripts/find-ad-consent-proof.js   (then type the email)
import { createInterface } from 'node:readline/promises';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import pkg from 'pg';
import { adConsentProofKey } from '../common/ads/ad-consent-proof.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { describeFailure, ScriptError } from './script-failure.js';

const { Pool } = pkg;

async function main() {
  const secret = process.env.ENCRYPTION_KEY;
  const databaseUrl = process.env.DATABASE_URL;
  if (!secret || secret.length < 32) {
    throw new ScriptError('ENCRYPTION_KEY must be set and at least 32 chars');
  }
  if (!databaseUrl) throw new ScriptError('DATABASE_URL must be set');
  const input = createInterface({ input: process.stdin });
  const { value: email } = await input[Symbol.asyncIterator]().next();
  input.close();
  if (!email?.trim()) throw new ScriptError('An email is needed');

  const legacy = process.env.ENCRYPTION_KEY_LEGACY;
  const keys = [secret, ...(legacy ? [legacy] : [])].map((one) =>
    CryptoService.deriveKey(one),
  );
  const pool = new Pool({ connectionString: databaseUrl });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  try {
    const proofs = await prisma.adConsentProof.findMany({
      where: {
        personKey: {
          in: keys.map((key) =>
            adConsentProofKey(
              {
                fingerprint: (purpose, value) =>
                  CryptoService.fingerprintWithKey(purpose, value, key),
              },
              email,
            ),
          ),
        },
      },
      orderBy: { answeredAt: 'asc' },
      select: { choice: true, textVersion: true, answeredAt: true },
    });
    console.log(JSON.stringify(proofs, null, 2));
    console.error(`${proofs.length} found, looking with ${keys.length} key(s)`);
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(`Failed: ${describeFailure(err)}`);
  process.exit(1);
});
