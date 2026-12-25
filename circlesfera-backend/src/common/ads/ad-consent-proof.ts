import { AD_OBJECTION_PROOF_IN_FORCE_FROM } from '@circlesfera/shared';
import type { Prisma } from '@prisma/client';
import type { CryptoService } from '../services/crypto.service.js';

// How long the proof of an answer about ads outlives its account.
export const AD_CONSENT_PROOF_YEARS = 3;

const KEY_PURPOSE = 'ad-consent-proof';

// The key a proof is found by: from the email of the account alone, and only
// with the server's secret. It cannot be worked out again once the account is
// gone: a secret that is replaced has to be kept while a proof made with it is.
export function adConsentProofKey(
  crypto: Pick<CryptoService, 'fingerprint'>,
  email: string,
): string {
  return crypto.fingerprint(KEY_PURPOSE, email.trim().toLowerCase());
}

// Keeps, of the answers about ads of an account about to be erased, only what
// proves them: the option, when, and the version of the texts; and, of an
// objection to ads chosen by context, when it was made, once the Privacy Policy
// says so. Called in the transaction that erases the account, before both go
// with it.
export async function keepAdConsentProof(
  tx: Pick<
    Prisma.TransactionClient,
    'user' | 'adConsent' | 'adContextObjection' | 'adConsentProof'
  >,
  crypto: Pick<CryptoService, 'fingerprint'>,
  userId: string,
  now: Date = new Date(),
): Promise<void> {
  const answers = await tx.adConsent.findMany({
    where: { userId },
    orderBy: { seq: 'asc' },
    select: { choice: true, textVersion: true, createdAt: true },
  });
  const objection =
    now >= new Date(AD_OBJECTION_PROOF_IN_FORCE_FROM)
      ? await tx.adContextObjection.findUnique({
          where: { userId },
          select: { createdAt: true },
        })
      : null;
  const proofs = [
    ...answers,
    ...(objection ? [{ choice: null, textVersion: null, ...objection }] : []),
  ];
  if (proofs.length === 0) return;
  const { email } = await tx.user.findUniqueOrThrow({
    where: { id: userId },
    select: { email: true },
  });
  const personKey = adConsentProofKey(crypto, email);
  const eraseAfter = new Date(now);
  eraseAfter.setUTCFullYear(now.getUTCFullYear() + AD_CONSENT_PROOF_YEARS);
  await tx.adConsentProof.createMany({
    data: proofs.map(({ choice, textVersion, createdAt }) => ({
      personKey,
      choice,
      textVersion,
      answeredAt: createdAt,
      eraseAfter,
    })),
  });
}
