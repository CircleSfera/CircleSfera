import { normalizeEmail } from './email.util.js';

// Prisma 7 compiles a case-insensitive `equals`, `contains` or `startsWith`
// filter to Postgres ILIKE and sends the value as it is, with no ESCAPE
// clause: in it `_` stands for any one character and `%` for any run of
// them, so `j_hn` finds john, and `%` finds anyone. Every case-insensitive
// filter goes through the functions below, which escape the value first or
// compare by value; a spec (like-filter.guard.spec.ts) fails when one is
// written by hand again.
//
// Usernames are stored as typed, upper case included. A case-insensitive
// `in` is the one filter Prisma compiles to an equality, not a pattern:
// lower("username") IN (lower($1), ...). The unique index on
// lower("username") serves it, so a
// lookup by username reads that index instead of every Profile, and `_` and
// `%` in the name are only themselves.

// The value with the characters LIKE and ILIKE read as patterns written as
// themselves. `\` is Postgres's default escape for both.
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

// The text holds the value, whatever the case of either.
export function containsIgnoringCase(value: string) {
  return { contains: escapeLike(value), mode: 'insensitive' as const };
}

// The text starts with the value, whatever the case of either.
export function startsWithIgnoringCase(value: string) {
  return { startsWith: escapeLike(value), mode: 'insensitive' as const };
}

// The Profile whose username is this one, whatever the case.
export function usernameEquals(username: string) {
  return usernameIn([username]);
}

// The account or sign-in whose email is this one, whatever the case either
// is written in. Prisma compiles a case-insensitive `in` to
// `LOWER(email) IN (LOWER($1))`: an equality, never ILIKE, so `_` and `%`
// in an email are themselves and need no escaping. The email is asked for
// in its one form (normalizeEmail); rows saved with capitals before emails
// had one form are found too (email-one-form.e2e-spec.ts).
export function emailEquals(email: string) {
  return emailIn([email]);
}

// The rows whose email is any of these, compared as emailEquals does.
export function emailIn(emails: string[]) {
  const asked = [...new Set(emails.map(normalizeEmail))];
  return { email: { in: asked, mode: 'insensitive' as const } };
}

// The row found by usernameEquals, only when its username really is the
// one asked for: a second check, by value, that no pattern can widen.
export function withUsername<T extends { username: string }>(
  row: T | null,
  username: string,
): T | null {
  return row && row.username.toLowerCase() === username.toLowerCase()
    ? row
    : null;
}

// The Profiles whose username is any of these, whatever the case. A name
// written in several cases (@ana, @ANA) is asked for once. No name, no
// Profile: an empty `in` matches nothing.
export function usernameIn(usernames: string[]) {
  const names = [
    ...new Map(usernames.map((name) => [name.toLowerCase(), name])).values(),
  ];
  return { username: { in: names, mode: 'insensitive' as const } };
}

// The rows found by usernameIn whose username really is one of the names
// asked for, each row once: the second check of withUsername, for a list.
export function withUsernames<T extends { id: string; username: string }>(
  rows: T[],
  usernames: string[],
): T[] {
  const asked = new Set(usernames.map((name) => name.toLowerCase()));
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (seen.has(row.id) || !asked.has(row.username.toLowerCase())) {
      return false;
    }
    seen.add(row.id);
    return true;
  });
}
