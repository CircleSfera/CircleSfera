// In-memory stand-in for prisma.profile.findMany, for unit tests of username
// lookups. It reads the filters the way Prisma sends them to Postgres:
// `username: { in }` is an exact comparison, case included; in the
// insensitive mode it is lower(username) IN (lower($1), ...), still by
// value; and a case-insensitive `equals` is an ILIKE, where an unescaped `_`
// matches any one character and `%` any run of them (see
// like-filter.util.ts). So a test sees both a lookup that misses another
// case and one that a pattern widens.

type Row = { id: string; username: string } & Record<string, unknown>;

type StringFilter = { in?: string[]; equals?: string; mode?: string };
type IdFilter = { in?: string[]; not?: string; notIn?: string[] };
type Where = {
  username?: StringFilter;
  id?: IdFilter;
  OR?: Where[];
};

// The ILIKE pattern as a regular expression, `\` escaping the next character.
function ilike(pattern: string): RegExp {
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\' && i + 1 < pattern.length) {
      i++;
      source += pattern[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    } else if (c === '_') {
      source += '.';
    } else if (c === '%') {
      source += '.*';
    } else {
      source += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`, 'i');
}

function usernameMatches(username: string, filter: StringFilter): boolean {
  if (filter.in) {
    const insensitive = filter.mode === 'insensitive';
    const lower = (name: string) => (insensitive ? name.toLowerCase() : name);
    if (!filter.in.some((name) => lower(name) === lower(username))) {
      return false;
    }
  }
  if (filter.equals !== undefined) {
    return filter.mode === 'insensitive'
      ? ilike(filter.equals).test(username)
      : filter.equals === username;
  }
  return true;
}

function idMatches(id: string, filter: IdFilter): boolean {
  if (filter.in && !filter.in.includes(id)) return false;
  if (filter.notIn?.includes(id)) return false;
  if (filter.not !== undefined && filter.not === id) return false;
  return true;
}

function matches(row: Row, where: Where): boolean {
  if (where.username && !usernameMatches(row.username, where.username)) {
    return false;
  }
  if (where.id && !idMatches(row.id, where.id)) return false;
  if (where.OR && !where.OR.some((w) => matches(row, w))) return false;
  return true;
}

// A findMany over these Profiles. Each row comes back at most once, as a
// database returns it.
export function fakeProfileFindMany(rows: Row[]) {
  return async (args: { where?: Where } = {}) =>
    rows.filter((row) => matches(row, args.where ?? {}));
}
