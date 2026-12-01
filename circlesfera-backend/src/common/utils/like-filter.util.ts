// Prisma 7 compiles a case-insensitive `equals`, `contains` or `startsWith`
// filter to Postgres ILIKE and sends the value as it is, with no ESCAPE
// clause: in it `_` stands for any one character and `%` for any run of
// them, so `j_hn` finds john, and `%` finds anyone. Every case-insensitive
// filter goes through the functions below, which escape the value first; a
// spec (like-filter.guard.spec.ts) fails when one is written by hand again.
//
// Usernames are stored as typed, upper case included, and the unique index
// on them tells case apart, so no index or column holds the lowered value
// an exact equality could use: an escaped ILIKE is the comparison.

// The value with the characters LIKE and ILIKE read as patterns written as
// themselves. `\` is Postgres's default escape for both.
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

// The text equals the value, whatever the case of either.
export function equalsIgnoringCase(value: string) {
  return { equals: escapeLike(value), mode: 'insensitive' as const };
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
  return { username: equalsIgnoringCase(username) };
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
