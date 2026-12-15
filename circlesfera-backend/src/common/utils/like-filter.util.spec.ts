import { describe, expect, it } from 'vitest';
import {
  containsIgnoringCase,
  emailEquals,
  equalsIgnoringCase,
  escapeLike,
  startsWithIgnoringCase,
  usernameEquals,
  usernameIn,
  withUsername,
  withUsernames,
} from './like-filter.util.js';

describe('like-filter.util', () => {
  it('escapes the characters LIKE reads as patterns, the escape first', () => {
    expect(escapeLike('john_doe')).toBe('john\\_doe');
    expect(escapeLike('%')).toBe('\\%');
    expect(escapeLike('a\\_b%')).toBe('a\\\\\\_b\\%');
    expect(escapeLike('john.doe')).toBe('john.doe');
  });

  it('builds the case-insensitive filters with the value escaped', () => {
    expect(equalsIgnoringCase('j_n')).toEqual({
      equals: 'j\\_n',
      mode: 'insensitive',
    });
    expect(containsIgnoringCase('a%b')).toEqual({
      contains: 'a\\%b',
      mode: 'insensitive',
    });
    expect(startsWithIgnoringCase('_a')).toEqual({
      startsWith: '\\_a',
      mode: 'insensitive',
    });
    expect(usernameEquals('Ana')).toEqual({
      username: { equals: 'Ana', mode: 'insensitive' },
    });
  });

  it('asks for an email in its one form, as an equality in any case: never a pattern', () => {
    // A case-insensitive `in` is LOWER(email) IN (LOWER($1)): `_` and `%`
    // are themselves, so the value is sent as it is, not escaped.
    expect(emailEquals('  A_b%@Example.COM ')).toEqual({
      email: { in: ['a_b%@example.com'], mode: 'insensitive' },
    });
  });

  it('keeps a row only when its username is the one asked for, whatever the case', () => {
    const row = { id: 'p1', username: 'John_Doe' };
    expect(withUsername(row, 'john_doe')).toBe(row);
    expect(withUsername(row, 'JOHN_DOE')).toBe(row);
    expect(withUsername(row, 'john.doe')).toBeNull();
    expect(withUsername(row, 'j%')).toBeNull();
    expect(withUsername(null, 'john_doe')).toBeNull();
  });

  it('asks for a list of usernames each once, escaped, whatever the case written', () => {
    expect(usernameIn(['ana', 'ANA', 'Ana', 'john_doe'])).toEqual({
      OR: [
        { username: { equals: 'Ana', mode: 'insensitive' } },
        { username: { equals: 'john\\_doe', mode: 'insensitive' } },
      ],
    });
    expect(usernameIn([])).toEqual({ OR: [] });
  });

  it('keeps of a list only the rows whose username was asked for, each once', () => {
    const ana = { id: 'p1', username: 'Ana' };
    const dot = { id: 'p2', username: 'john.doe' };
    const under = { id: 'p3', username: 'John_Doe' };
    expect(
      withUsernames([ana, dot, under, ana], ['ana', 'ANA', 'john_doe']),
    ).toEqual([ana, under]);
  });
});
