import type { Prisma } from '@prisma/client';

// There is one /ana, whatever the case, but no index enforces it yet: the
// unique index on usernames tells case apart. Every write that gives a
// Profile a name (sign-up, a new Profile, a rename) takes this lock in its
// transaction and then checks the name again, so two of them asking for ana
// and Ana at the same moment wait their turn and the second sees the first.
//
// The class of the locks; the second key is the hash of the name in lower
// case, so writes of different names do not wait for each other. A two-key
// lock never meets the one-key locks used elsewhere.
const USERNAME_LOCK = 7_340_010;

/** Held until the transaction ends. */
export async function lockUsername(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  username: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${USERNAME_LOCK}::int4, hashtext(lower(${username}::text)))`;
}
