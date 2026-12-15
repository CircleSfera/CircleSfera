import { describe, expect, it, vi } from 'vitest';
import {
  EMAIL_MATCHES_READ,
  isEmailTaken,
  normalizeEmail,
  soleEmailMatch,
} from './email.util.js';

describe('email.util', () => {
  it('writes an email in its one form: trimmed, in lower case', () => {
    expect(normalizeEmail('  Ana@Example.COM ')).toBe('ana@example.com');
    expect(normalizeEmail('a_b@x.com')).toBe('a_b@x.com');
  });

  describe('soleEmailMatch', () => {
    const logger = () => ({ warn: vi.fn() });

    it('reads two rows: enough to tell one from more', () => {
      expect(EMAIL_MATCHES_READ).toBe(2);
    });

    it('gives the one row an email names, or nothing, without a warning', () => {
      const log = logger();
      expect(soleEmailMatch([{ id: 's-1' }], log, 'Flow')).toEqual({
        id: 's-1',
      });
      expect(soleEmailMatch([], log, 'Flow')).toBeNull();
      expect(log.warn).not.toHaveBeenCalled();
    });

    it('takes none of two rows that hold the email in different cases, and warns with the flow only', () => {
      const log = logger();
      const rows = [
        { id: 's-1', email: 'Ana@Example.com' },
        { id: 's-2', email: 'ana@example.com' },
      ];

      expect(soleEmailMatch(rows, log, 'Password sign-in')).toBeNull();
      expect(log.warn).toHaveBeenCalledTimes(1);
      const [message] = log.warn.mock.calls[0];
      expect(message).toContain('Password sign-in');
      expect(message).not.toMatch(/ana|example|s-1|s-2/i);
    });
  });

  describe('isEmailTaken', () => {
    // A unique violation as the Postgres adapter reports it.
    const violation = (constraint: object, code = 'P2002') =>
      Object.assign(new Error('Unique constraint failed'), {
        code,
        meta: {
          driverAdapterError: {
            cause: { kind: 'UniqueConstraintViolation', constraint },
          },
        },
      });

    it('sees the email index of the accounts and of the sign-ins', () => {
      expect(isEmailTaken(violation({ index: 'users_email_key' }))).toBe(true);
      expect(isEmailTaken(violation({ index: 'sign_ins_email_key' }))).toBe(
        true,
      );
      expect(isEmailTaken(violation({ fields: ['email'] }))).toBe(true);
    });

    it('sees the unique indexes on lower(email), which refuse an email in another case', () => {
      expect(isEmailTaken(violation({ index: 'users_email_lower_key' }))).toBe(
        true,
      );
      expect(
        isEmailTaken(violation({ index: 'sign_ins_email_lower_key' })),
      ).toBe(true);
    });

    it('takes no other failure for a taken email', () => {
      expect(isEmailTaken(violation({ index: 'profiles_username_key' }))).toBe(
        false,
      );
      expect(isEmailTaken(violation({ fields: ['userId', 'email'] }))).toBe(
        false,
      );
      expect(
        isEmailTaken(violation({ index: 'users_email_key' }, 'P2003')),
      ).toBe(false);
      expect(
        isEmailTaken(Object.assign(new Error('x'), { code: 'P2002' })),
      ).toBe(false);
      expect(isEmailTaken(new Error('connection lost'))).toBe(false);
      expect(isEmailTaken(undefined)).toBe(false);
    });
  });
});
