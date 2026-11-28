import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../app.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FakePrisma } from '../testing/fake-prisma.js';
import { newEncryptionKey } from '../testing/helpdesk-app.js';
import { loadAuthConfig } from './auth.config.js';

describe('the sign-in settings', () => {
  const key = newEncryptionKey();

  it('reads the key, the web origin and a non-Secure cookie in test', () => {
    const config = loadAuthConfig({
      NODE_ENV: 'test',
      HELPDESK_TOTP_ENCRYPTION_KEY: key,
      HELPDESK_WEB_ORIGIN: 'https://helpdesk.example.com',
    });

    expect(config.totpKey).toEqual(Buffer.from(key, 'base64'));
    expect(config.webOrigin).toBe('https://helpdesk.example.com');
    expect(config.secureCookies).toBe(false);
  });

  it('allows no web origin in development and test only', () => {
    expect(
      loadAuthConfig({
        NODE_ENV: 'development',
        HELPDESK_TOTP_ENCRYPTION_KEY: key,
      }).webOrigin,
    ).toBeNull();
    for (const NODE_ENV of ['production', undefined, 'staging']) {
      expect(() =>
        loadAuthConfig({ NODE_ENV, HELPDESK_TOTP_ENCRYPTION_KEY: key }),
      ).toThrow('HELPDESK_WEB_ORIGIN is not defined');
    }
  });

  it('sends the cookie Secure everywhere but development and test, NODE_ENV unset included', () => {
    for (const NODE_ENV of ['production', undefined]) {
      const config = loadAuthConfig({
        NODE_ENV,
        HELPDESK_TOTP_ENCRYPTION_KEY: key,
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
        HELPDESK_TOTP_ENCRYPTION_KEY: key,
        HELPDESK_WEB_ORIGIN: origin,
      }),
    ).toThrow('HELPDESK_WEB_ORIGIN must be an origin');
  });

  it('refuses a missing key', () => {
    expect(() => loadAuthConfig({ NODE_ENV: 'test' })).toThrow(
      'HELPDESK_TOTP_ENCRYPTION_KEY is not defined',
    );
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
      loadAuthConfig({ NODE_ENV: 'test', HELPDESK_TOTP_ENCRYPTION_KEY: value });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toBe(
      'HELPDESK_TOTP_ENCRYPTION_KEY must be 32 random bytes in base64',
    );
    expect(message).not.toContain(value.trim());
  });
});

describe('the start of the app', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function start() {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(new FakePrisma())
      .compile();
    const app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    return app;
  }

  it('is refused without the encryption key', async () => {
    vi.stubEnv('HELPDESK_TOTP_ENCRYPTION_KEY', '');

    await expect(start()).rejects.toThrow(
      'HELPDESK_TOTP_ENCRYPTION_KEY is not defined',
    );
  });

  it('is refused with a malformed key', async () => {
    vi.stubEnv('HELPDESK_TOTP_ENCRYPTION_KEY', 'too-short');

    await expect(start()).rejects.toThrow(
      'HELPDESK_TOTP_ENCRYPTION_KEY must be 32 random bytes in base64',
    );
  });

  it('is refused in production without the web origin', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('HELPDESK_TOTP_ENCRYPTION_KEY', newEncryptionKey());
    vi.stubEnv('HELPDESK_WEB_ORIGIN', '');

    await expect(start()).rejects.toThrow('HELPDESK_WEB_ORIGIN is not defined');
  });

  it('goes ahead with a good key', async () => {
    vi.stubEnv('HELPDESK_TOTP_ENCRYPTION_KEY', newEncryptionKey());

    const app = await start();
    await app.close();
  });
});
