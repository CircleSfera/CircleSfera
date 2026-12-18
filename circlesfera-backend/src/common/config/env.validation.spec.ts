import { describe, expect, it } from 'vitest';
import { Environment, validateEnv } from './env.validation.js';

describe('validateEnv', () => {
  it('supplies default configuration values in development mode', () => {
    const validated = validateEnv({});
    expect(validated.NODE_ENV).toBe(Environment.Development);
    expect(validated.PORT).toBe(3000);
    expect(validated.FRONTEND_URL).toBe('http://localhost:5173');
    expect(validated.REDIS_HOST).toBe('localhost');
    expect(validated.REDIS_PORT).toBe(6379);
  });

  it('parses valid custom configurations', () => {
    const validated = validateEnv({
      NODE_ENV: 'test',
      PORT: '4000',
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/cs_test',
      FRONTEND_URL: 'https://app.circlesfera.com',
      REDIS_HOST: 'redis.internal',
      REDIS_PORT: '6380',
    });

    expect(validated.NODE_ENV).toBe(Environment.Test);
    expect(validated.PORT).toBe(4000);
    expect(validated.DATABASE_URL).toBe(
      'postgresql://postgres:postgres@localhost:5432/cs_test',
    );
    expect(validated.FRONTEND_URL).toBe('https://app.circlesfera.com');
    expect(validated.REDIS_HOST).toBe('redis.internal');
    expect(validated.REDIS_PORT).toBe(6380);
  });

  it('rejects invalid NODE_ENV enum value', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'staging',
      }),
    ).toThrow(/Environment validation failed/);
  });

  it('rejects invalid PORT type', () => {
    expect(() =>
      validateEnv({
        PORT: 'not-a-number',
      }),
    ).toThrow(/Environment validation failed/);
  });

  describe('production environment invariants', () => {
    const validProdBase = {
      NODE_ENV: 'production',
      JWT_SECRET: 'user-prod-secret-1234567890',
      JWT_ADMIN_SECRET: 'admin-prod-secret-0987654321',
      CSRF_SECRET: 'csrf-prod-secret-abcdef123456',
    };

    it('passes when all production secrets are valid and distinct', () => {
      const validated = validateEnv(validProdBase);
      expect(validated.NODE_ENV).toBe(Environment.Production);
      expect(validated.JWT_SECRET).toBe('user-prod-secret-1234567890');
    });

    it('throws if JWT_SECRET is missing in production', () => {
      const config = { ...validProdBase, JWT_SECRET: undefined };
      expect(() => validateEnv(config)).toThrow(/Missing JWT_SECRET/);
    });

    it('throws if JWT_ADMIN_SECRET is missing in production', () => {
      const config = { ...validProdBase, JWT_ADMIN_SECRET: undefined };
      expect(() => validateEnv(config)).toThrow(/Missing JWT_ADMIN_SECRET/);
    });

    it('throws if JWT_ADMIN_SECRET is identical to JWT_SECRET in production', () => {
      const config = {
        ...validProdBase,
        JWT_SECRET: 'same-secret-123456789',
        JWT_ADMIN_SECRET: 'same-secret-123456789',
      };
      expect(() => validateEnv(config)).toThrow(/Invalid JWT_ADMIN_SECRET/);
    });

    it('throws if CSRF_SECRET is missing in production', () => {
      const config = { ...validProdBase, CSRF_SECRET: undefined };
      expect(() => validateEnv(config)).toThrow(/Missing CSRF_SECRET/);
    });
  });

  describe('the Help Desk host settings', () => {
    // As the Help Desk makes one: 32 random bytes in base64url.
    const secret = 'Zk9yX3Rlc3RzX29ubHlfX19fX19fX19fX19fX19fX18';

    it('starts without a signing secret, and names the organization circlesfera', () => {
      const validated = validateEnv({});
      expect(validated.HELPDESK_HOST_SIGNING_SECRET).toBeUndefined();
      expect(validated.HELPDESK_HOST_ORGANIZATION).toBe('circlesfera');
    });

    it('takes a blank signing secret as none', () => {
      expect(
        validateEnv({ HELPDESK_HOST_SIGNING_SECRET: '   ' })
          .HELPDESK_HOST_SIGNING_SECRET,
      ).toBeUndefined();
    });

    it('takes a blank organization slug as the default, as the routes do', () => {
      for (const blank of ['', '   ']) {
        expect(
          validateEnv({ HELPDESK_HOST_ORGANIZATION: blank })
            .HELPDESK_HOST_ORGANIZATION,
        ).toBe('circlesfera');
      }
    });

    it('counts the characters of the signing secret without the spaces around it', () => {
      expect(() =>
        validateEnv({ HELPDESK_HOST_SIGNING_SECRET: `a${' '.repeat(31)}` }),
      ).toThrow(/HELPDESK_HOST_SIGNING_SECRET/);
      expect(() =>
        validateEnv({
          HELPDESK_HOST_SIGNING_SECRET: ` ${'a'.repeat(31)}\n`,
        }),
      ).toThrow(/HELPDESK_HOST_SIGNING_SECRET/);
      expect(
        validateEnv({ HELPDESK_HOST_SIGNING_SECRET: `  ${secret}\n` })
          .HELPDESK_HOST_SIGNING_SECRET,
      ).toBe(secret);
    });

    it('takes a signing secret the Help Desk could have made', () => {
      expect(
        validateEnv({ HELPDESK_HOST_SIGNING_SECRET: secret })
          .HELPDESK_HOST_SIGNING_SECRET,
      ).toBe(secret);
    });

    it('refuses to start with a signing secret shorter than 32 characters', () => {
      expect(() =>
        validateEnv({ HELPDESK_HOST_SIGNING_SECRET: 'a'.repeat(31) }),
      ).toThrow(/HELPDESK_HOST_SIGNING_SECRET/);
      expect(
        validateEnv({ HELPDESK_HOST_SIGNING_SECRET: 'a'.repeat(32) })
          .HELPDESK_HOST_SIGNING_SECRET,
      ).toHaveLength(32);
    });

    it('takes another organization slug, and refuses one the Help Desk would not', () => {
      expect(
        validateEnv({ HELPDESK_HOST_ORGANIZATION: 'acme-2' })
          .HELPDESK_HOST_ORGANIZATION,
      ).toBe('acme-2');
      for (const slug of ['Acme', 'acme.x', '-acme', 'acme-', 'a b']) {
        expect(() => validateEnv({ HELPDESK_HOST_ORGANIZATION: slug })).toThrow(
          /HELPDESK_HOST_ORGANIZATION/,
        );
      }
    });
  });
});
