import { Test } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../app.module.js';
import { configureApp, trustedProxyHops } from '../app.setup.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FakePrisma } from '../testing/fake-prisma.js';
import { newAuthKey } from '../testing/helpdesk-app.js';
import {
  deriveKey,
  loadAuthConfig,
  RECOVERY_CODE_KEY_INFO,
  TOTP_KEY_INFO,
} from './auth.config.js';

describe('the sign-in settings', () => {
  const key = newAuthKey();

  it('reads the key, the web origin and a non-Secure cookie in test', () => {
    const config = loadAuthConfig({
      NODE_ENV: 'test',
      HELPDESK_AUTH_KEY: key,
      HELPDESK_WEB_ORIGIN: 'https://helpdesk.example.com',
    });

    expect(config.webOrigin).toBe('https://helpdesk.example.com');
    expect(config.secureCookies).toBe(false);
  });

  it('derives one key per use from HELPDESK_AUTH_KEY, neither of them the key itself', () => {
    const master = Buffer.from(key, 'base64');
    const config = loadAuthConfig({ NODE_ENV: 'test', HELPDESK_AUTH_KEY: key });

    expect(config.totpKey).toHaveLength(32);
    expect(config.recoveryCodeKey).toHaveLength(32);
    expect(config.totpKey.equals(config.recoveryCodeKey)).toBe(false);
    expect(config.totpKey.equals(master)).toBe(false);
    expect(config.recoveryCodeKey.equals(master)).toBe(false);
    // The same key gives the same subkeys at every start.
    expect(config.totpKey).toEqual(deriveKey(master, TOTP_KEY_INFO));
    expect(config.recoveryCodeKey).toEqual(
      deriveKey(master, RECOVERY_CODE_KEY_INFO),
    );
  });

  it('derives with HKDF-SHA256 and an empty salt, as RFC 5869 defines it', () => {
    // RFC 5869, appendix A.3 (SHA-256, empty salt, empty info): the first
    // 32 bytes of its output keying material.
    const ikm = Buffer.alloc(22, 0x0b);
    expect(deriveKey(ikm, '').toString('hex')).toBe(
      '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d',
    );
  });

  it('allows no web origin in development and test only', () => {
    expect(
      loadAuthConfig({ NODE_ENV: 'development', HELPDESK_AUTH_KEY: key })
        .webOrigin,
    ).toBeNull();
    for (const NODE_ENV of ['production', undefined, 'staging']) {
      expect(() =>
        loadAuthConfig({ NODE_ENV, HELPDESK_AUTH_KEY: key }),
      ).toThrow('HELPDESK_WEB_ORIGIN is not defined');
    }
  });

  it('sends the cookie Secure everywhere but development and test, NODE_ENV unset included', () => {
    for (const NODE_ENV of ['production', undefined]) {
      const config = loadAuthConfig({
        NODE_ENV,
        HELPDESK_AUTH_KEY: key,
        HELPDESK_WEB_ORIGIN: 'https://helpdesk.example.com',
      });
      expect(config.secureCookies).toBe(true);
    }
  });

  it.each([
    'https://helpdesk.example.com/',
    'https://helpdesk.example.com/app',
    'helpdesk.example.com',
    'not a url',
  ])('refuses %s as the web origin', (origin) => {
    expect(() =>
      loadAuthConfig({
        NODE_ENV: 'test',
        HELPDESK_AUTH_KEY: key,
        HELPDESK_WEB_ORIGIN: origin,
      }),
    ).toThrow('HELPDESK_WEB_ORIGIN must be an origin');
  });

  it('refuses a missing key, the former name included', () => {
    expect(() => loadAuthConfig({ NODE_ENV: 'test' })).toThrow(
      'HELPDESK_AUTH_KEY is not defined',
    );
    expect(() =>
      loadAuthConfig({ NODE_ENV: 'test', HELPDESK_TOTP_ENCRYPTION_KEY: key }),
    ).toThrow('HELPDESK_AUTH_KEY is not defined');
  });

  it.each([
    ['16 bytes', Buffer.alloc(16, 1).toString('base64')],
    ['33 bytes', Buffer.alloc(33, 1).toString('base64')],
    ['not base64', `${'*'.repeat(43)}=`],
    ['32 characters of text', 'a-32-character-passphrase-here!!'],
    ['base64 with spaces', ` ${key}`],
  ])('refuses a key of %s, without printing it', (_label, value) => {
    let message = '';
    try {
      loadAuthConfig({ NODE_ENV: 'test', HELPDESK_AUTH_KEY: value });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toBe('HELPDESK_AUTH_KEY must be 32 random bytes in base64');
    expect(message).not.toContain(value.trim());
  });
});

describe('the proxies to trust', () => {
  it('are none by default', () => {
    expect(trustedProxyHops({})).toBe(0);
    expect(trustedProxyHops({ HELPDESK_TRUST_PROXY: '' })).toBe(0);
  });

  it('are a whole number of hops', () => {
    expect(trustedProxyHops({ HELPDESK_TRUST_PROXY: '0' })).toBe(0);
    expect(trustedProxyHops({ HELPDESK_TRUST_PROXY: '2' })).toBe(2);
  });

  it.each(['-1', '1.5', 'true', ' 1', 'loopback'])('refuse %s', (value) => {
    expect(() => trustedProxyHops({ HELPDESK_TRUST_PROXY: value })).toThrow(
      'HELPDESK_TRUST_PROXY must be a whole number of 0 or more',
    );
  });
});

describe('the start of the app', () => {
  beforeEach(() => {
    vi.stubEnv('HELPDESK_HOST_SECRETS_KEY', newAuthKey());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function start() {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(new FakePrisma())
      .compile();
    const app = configureApp(
      moduleRef.createNestApplication({ logger: false }),
    );
    await app.init();
    return app;
  }

  it('is refused without the key', async () => {
    vi.stubEnv('HELPDESK_AUTH_KEY', '');

    await expect(start()).rejects.toThrow('HELPDESK_AUTH_KEY is not defined');
  });

  it('is refused with a malformed key', async () => {
    vi.stubEnv('HELPDESK_AUTH_KEY', 'too-short');

    await expect(start()).rejects.toThrow(
      'HELPDESK_AUTH_KEY must be 32 random bytes in base64',
    );
  });

  it('is refused in production without the web origin', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('HELPDESK_AUTH_KEY', newAuthKey());
    vi.stubEnv('HELPDESK_WEB_ORIGIN', '');

    await expect(start()).rejects.toThrow('HELPDESK_WEB_ORIGIN is not defined');
  });

  it('is refused with a malformed proxy count', async () => {
    vi.stubEnv('HELPDESK_AUTH_KEY', newAuthKey());
    vi.stubEnv('HELPDESK_TRUST_PROXY', 'yes');

    await expect(start()).rejects.toThrow('HELPDESK_TRUST_PROXY');
  });

  it('goes ahead with a good key', async () => {
    vi.stubEnv('HELPDESK_AUTH_KEY', newAuthKey());

    const app = await start();
    await app.close();
  });
});
