import type { PrismaClient } from '@prisma/client';
import { CryptoService } from '../../common/services/crypto.service.js';

/**
 * Encrypts with the new key the secrets of the authenticator apps kept with
 * the one before, for when the key is changed. Each is written only while the
 * sign-in still holds the one that was read, so a second step set up or
 * turned off meanwhile stays as it is. Safe to run again. A secret kept from
 * before they were encrypted is left for its next use, which encrypts it.
 */
export async function reencryptAppSecrets(
  prisma: Pick<PrismaClient, 'signIn'>,
  oldKey: Buffer,
  newKey: Buffer,
  { dryRun = false, batch = 200 } = {},
) {
  const counts = {
    scanned: 0,
    updated: 0,
    alreadyCurrent: 0,
    notCiphertext: 0,
    failed: 0,
  };
  const open = (secret: string, key: Buffer) => {
    try {
      return CryptoService.decryptWithKey(secret, key);
    } catch {
      return null;
    }
  };
  let lastId: string | undefined;
  for (;;) {
    const rows = await prisma.signIn.findMany({
      where: {
        ...(lastId && { id: { gt: lastId } }),
        twoFactorSecret: { not: null },
      },
      select: { id: true, twoFactorSecret: true },
      orderBy: { id: 'asc' },
      take: batch,
    });
    if (rows.length === 0) return counts;
    for (const { id, twoFactorSecret } of rows) {
      lastId = id;
      // Asked for by the query.
      const kept = twoFactorSecret as string;
      counts.scanned++;
      if (!kept.includes(':')) {
        counts.notCiphertext++;
        continue;
      }
      const secret = open(kept, oldKey);
      if (secret === null) {
        if (open(kept, newKey) === null) counts.failed++;
        else counts.alreadyCurrent++;
        continue;
      }
      if (!dryRun) {
        const { count } = await prisma.signIn.updateMany({
          where: { id, twoFactorSecret: kept },
          data: {
            twoFactorSecret: CryptoService.encryptWithKey(secret, newKey),
          },
        });
        if (count === 0) continue;
      }
      counts.updated++;
    }
  }
}
