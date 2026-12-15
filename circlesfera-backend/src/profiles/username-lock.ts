import type { Prisma } from '@prisma/client';

// There is one /ana, whatever the case (PD-110). The unique index on
// lower(username) (migration 20270113090100) makes a second one impossible,
// whatever code writes the row. Every write that gives a Profile a name
// (sign-up, a new Profile, a rename) also takes this lock in its transaction
// and then checks the name again, so two of them asking for ana and Ana at
// the same moment wait their turn, the second sees the first and is told the
// name is taken, and the index is only reached by a writer that skips both:
// that one is told the same (isUsernameTaken).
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

// The unique indexes on profiles' usernames: the one that tells case apart
// (Prisma's @unique) and the one on lower(username).
const USERNAME_INDEXES = new Set([
  'profiles_username_key',
  'profiles_username_lower_key',
]);

type UniqueViolation = {
  code?: unknown;
  meta?: {
    target?: unknown;
    driverAdapterError?: {
      cause?: { constraint?: { index?: unknown; fields?: unknown } };
    };
  };
};

/**
 * Whether the error is the database refusing a Profile a username another
 * Profile has, in this case or another. Any other error, another unique
 * index's included (an email), is not.
 */
export function isUsernameTaken(error: unknown): boolean {
  const { code, meta } = (error ?? {}) as UniqueViolation;
  if (code !== 'P2002') return false;
  // Through the Postgres adapter: the index the row was refused by.
  const constraint = meta?.driverAdapterError?.cause?.constraint;
  if (typeof constraint?.index === 'string') {
    return USERNAME_INDEXES.has(constraint.index);
  }
  if (Array.isArray(constraint?.fields)) {
    return (
      constraint.fields.length === 1 && constraint.fields[0] === 'username'
    );
  }
  // Without it: the index's name, or its columns.
  const target = meta?.target;
  if (typeof target === 'string') return USERNAME_INDEXES.has(target);
  return (
    Array.isArray(target) && target.length === 1 && target[0] === 'username'
  );
}
