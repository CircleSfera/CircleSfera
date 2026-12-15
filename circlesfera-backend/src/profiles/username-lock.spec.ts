import { describe, expect, it } from 'vitest';
import { isUsernameTaken } from './username-lock.js';

// What Prisma throws, through the Postgres adapter, when a unique index
// refuses a row (read from Prisma 7.10 against Postgres 16).
const throughAdapter = (constraint: object, code = 'P2002') =>
  Object.assign(new Error('Unique constraint failed'), {
    code,
    meta: {
      modelName: 'Profile',
      driverAdapterError: {
        name: 'DriverAdapterError',
        cause: {
          originalCode: '23505',
          kind: 'UniqueConstraintViolation',
          constraint,
          table: 'profiles',
        },
      },
    },
  });

describe('isUsernameTaken', () => {
  it('is the index on lower(username), or the one that tells case apart, refusing a row', () => {
    expect(
      isUsernameTaken(throughAdapter({ index: 'profiles_username_lower_key' })),
    ).toBe(true);
    expect(
      isUsernameTaken(throughAdapter({ index: 'profiles_username_key' })),
    ).toBe(true);
    expect(isUsernameTaken(throughAdapter({ fields: ['username'] }))).toBe(
      true,
    );
  });

  it('is not another unique index refusing a row: an email is not a username', () => {
    expect(
      isUsernameTaken(throughAdapter({ index: 'sign_ins_email_key' })),
    ).toBe(false);
    expect(isUsernameTaken(throughAdapter({ index: 'users_email_key' }))).toBe(
      false,
    );
    expect(
      isUsernameTaken(throughAdapter({ fields: ['userId', 'username'] })),
    ).toBe(false);
  });

  it('reads the index from the error target when the adapter names none', () => {
    const target = (value: unknown) =>
      Object.assign(new Error('Unique constraint failed'), {
        code: 'P2002',
        meta: { target: value },
      });
    expect(isUsernameTaken(target('profiles_username_lower_key'))).toBe(true);
    expect(isUsernameTaken(target(['username']))).toBe(true);
    expect(isUsernameTaken(target(['email']))).toBe(false);
    expect(isUsernameTaken(target(undefined))).toBe(false);
  });

  it('is nothing else', () => {
    expect(
      isUsernameTaken(
        throughAdapter({ index: 'profiles_username_lower_key' }, 'P2003'),
      ),
    ).toBe(false);
    expect(isUsernameTaken(new Error('boom'))).toBe(false);
    expect(isUsernameTaken(null)).toBe(false);
    expect(isUsernameTaken(undefined)).toBe(false);
  });
});
