// An email has one form, the one it is stored and looked up in: without the
// spaces around it, in lower case. `Ana@Example.com` and ` ana@example.com`
// are one address.
//
// Rows saved before this keep the case they were typed in: the lookups find
// them all the same (emailEquals, like-filter.util.ts).
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// How many rows an email lookup reads: two tell one row from more than one.
export const EMAIL_MATCHES_READ = 2;

// The one row an email names, else nothing.
//
// More than one: rows that differ only in case. The unique indexes on
// lower(email) (migration 20270115090100) refuse them, so this is a guard
// that should never fire: if it does, none of them is taken for the person
// who typed the address, so no one signs in or resets a password as someone
// else; the flow goes on as for an email that names nobody. The warning says
// which flow met them, never the email or whose rows they are: staff find
// them by grouping lower(email).
export function soleEmailMatch<T>(
  rows: T[],
  logger: { warn(message: string): void },
  flow: string,
): T | null {
  if (rows.length > 1) {
    logger.warn(
      `${flow}: one email names more than one row, differing only in case; none was used`,
    );
    return null;
  }
  return rows[0] ?? null;
}

// The unique indexes on email of the accounts and of the sign-ins: the ones
// that tell case apart (Prisma's @unique) and the ones on lower(email).
const EMAIL_UNIQUE_INDEXES = new Set([
  'users_email_key',
  'sign_ins_email_key',
  'users_email_lower_key',
  'sign_ins_email_lower_key',
]);

type UniqueViolation = {
  code?: unknown;
  meta?: {
    driverAdapterError?: {
      cause?: { constraint?: { index?: unknown; fields?: unknown } };
    };
  };
};

// Whether a write failed because another row already holds the email: two
// sign-ups, or a sign-up and a new sign-in, writing the same address at the
// same moment. The Postgres adapter names the index it hit, else its columns.
export function isEmailTaken(error: unknown): boolean {
  const { code, meta } = (error ?? {}) as UniqueViolation;
  if (code !== 'P2002') return false;
  const constraint = meta?.driverAdapterError?.cause?.constraint;
  if (typeof constraint?.index === 'string') {
    return EMAIL_UNIQUE_INDEXES.has(constraint.index);
  }
  return (
    Array.isArray(constraint?.fields) &&
    constraint.fields.length === 1 &&
    constraint.fields[0] === 'email'
  );
}
