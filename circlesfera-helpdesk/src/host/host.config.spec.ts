import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../app.module.js';
import { configureApp } from '../app.setup.js';
import {
  deriveKey,
  loadAuthConfig,
  TOTP_KEY_INFO,
} from '../auth/auth.config.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { FakePrisma } from '../testing/fake-prisma.js';
import { newAuthKey } from '../testing/helpdesk-app.js';
import { HOST_SIGNING_SECRET_KEY_INFO, loadHostConfig } from './host.config.js';

describe('the settings of the calls to the hosts', () => {
  const key = newAuthKey();

  it('derives the key of the signing secrets from HELPDESK_HOST_SECRETS_KEY', () => {
    const master = Buffer.from(key, 'base64');
    const config = loadHostConfig({ HELPDESK_HOST_SECRETS_KEY: key });

    expect(config.signingSecretKey).toHaveLength(32);
    expect(config.signingSecretKey.equals(master)).toBe(false);
    expect(config.signingSecretKey).toEqual(
      deriveKey(master, HOST_SIGNING_SECRET_KEY_INFO),
    );
  });

  it('is a key of its own: the sign-in key is not read for it', () => {
    expect(() =>
      loadHostConfig({ NODE_ENV: 'test', HELPDESK_AUTH_KEY: key }),
    ).toThrow('HELPDESK_HOST_SECRETS_KEY is not defined');
    // The same value in both gives two different keys.
    const host = loadHostConfig({ HELPDESK_HOST_SECRETS_KEY: key });
    const auth = loadAuthConfig({ NODE_ENV: 'test', HELPDESK_AUTH_KEY: key });
    expect(host.signingSecretKey.equals(auth.totpKey)).toBe(false);
    expect(auth.totpKey).toEqual(
      deriveKey(Buffer.from(key, 'base64'), TOTP_KEY_INFO),
    );
  });

  it('allows plain HTTP to this machine in development and test only', () => {
    for (const NODE_ENV of ['development', 'test']) {
      expect(
        loadHostConfig({ NODE_ENV, HELPDESK_HOST_SECRETS_KEY: key })
          .allowLocalHttp,
      ).toBe(true);
    }
    for (const NODE_ENV of ['production', undefined, 'staging']) {
      expect(
        loadHostConfig({ NODE_ENV, HELPDESK_HOST_SECRETS_KEY: key })
          .allowLocalHttp,
      ).toBe(false);
    }
  });

  it('refuses a missing key', () => {
    expect(() => loadHostConfig({})).toThrow(
      'HELPDESK_HOST_SECRETS_KEY is not defined',
    );
    expect(() => loadHostConfig({ HELPDESK_HOST_SECRETS_KEY: '' })).toThrow(
      'HELPDESK_HOST_SECRETS_KEY is not defined',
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
      loadHostConfig({ HELPDESK_HOST_SECRETS_KEY: value });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toBe(
      'HELPDESK_HOST_SECRETS_KEY must be 32 random bytes in base64',
    );
    expect(message).not.toContain(value.trim());
  });
});

describe('the start of the app, for the calls to the hosts', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function start() {
    vi.stubEnv('HELPDESK_AUTH_KEY', newAuthKey());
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
    vi.stubEnv('HELPDESK_HOST_SECRETS_KEY', '');

    await expect(start()).rejects.toThrow(
      'HELPDESK_HOST_SECRETS_KEY is not defined',
    );
  });

  it('is refused with a malformed key', async () => {
    vi.stubEnv('HELPDESK_HOST_SECRETS_KEY', 'too-short');

    await expect(start()).rejects.toThrow(
      'HELPDESK_HOST_SECRETS_KEY must be 32 random bytes in base64',
    );
  });

  it('goes ahead with a good key', async () => {
    vi.stubEnv('HELPDESK_HOST_SECRETS_KEY', newAuthKey());

    const app = await start();
    await app.close();
  });
});
