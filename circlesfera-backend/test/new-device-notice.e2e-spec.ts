import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DeviceSignalService } from '../src/abuse/device-signal.service.js';
import { AppModule } from '../src/app.module.js';
import { softwarePasskey } from '../src/common/testing/software-passkey.js';
import { AccountEmailsService } from '../src/email/account-emails.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0.0.0 Safari/537.36';

// Against the real API: whoever comes in from a device the account had not
// been used from is told by email, once for each device, with a password or
// with a passkey.
describe('Notice of a sign-in from a new device (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let devices: DeviceSignalService;
  let userId = '';
  const told: { to: string; userAgent?: string | null }[] = [];

  const id = uniqueSuffix();
  const account = {
    email: `new_device_${id}@example.com`,
    password: 'Password123!',
    username: `new_device_${id}`,
    dateOfBirth: '1990-01-15',
    visitorId: 'device-of-sign-up',
  };
  const passkey = softwarePasskey();
  const rp = { rpID: 'localhost', origin: 'http://localhost:5173' };
  let csrf = { cookie: '', token: '' };

  const signIn = (visitorId?: string) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Cookie', [csrf.cookie])
      .set('x-csrf-token', csrf.token)
      .set('user-agent', CHROME)
      .send({
        identifier: account.email,
        password: account.password,
        visitorId,
      })
      .expect(200);

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);
    devices = app.get(DeviceSignalService);
    app.get(AccountEmailsService).sendNewSignInEmail = async (
      to,
      _locale,
      from,
    ) => {
      told.push({ to, userAgent: from.userAgent });
    };

    const res = await request(app.getHttpServer()).get('/api/v1/csrf-token');
    csrf = {
      token: res.body.csrfToken as string,
      cookie:
        ((res.get('Set-Cookie') as string[]) || []).find((c) =>
          c.startsWith('x-csrf-token='),
        ) || '',
    };
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set('Cookie', [csrf.cookie])
      .set('x-csrf-token', csrf.token)
      .send(account)
      .expect(201);
    const own = await prisma.signIn.findUniqueOrThrow({
      where: { email: account.email },
      select: { id: true, userId: true },
    });
    userId = own.userId;
    await prisma.passkey.create({
      data: {
        userId,
        signInId: own.id,
        credentialID: passkey.id,
        publicKey: passkey.publicKey,
        counter: BigInt(0),
        transports: ['internal'],
      },
    });
  });

  beforeEach(() => {
    told.length = 0;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: account.email } });
    await app.close();
  });

  it('is sent once for each new device, not for the one of the sign-up', async () => {
    await signIn(account.visitorId);
    expect(told).toEqual([]);

    await signIn('another-device');
    expect(told).toEqual([{ to: account.email, userAgent: CHROME }]);

    await signIn('another-device');
    expect(told).toHaveLength(1);
  });

  it('is sent for a device that says nothing of itself', async () => {
    await signIn();
    expect(told).toHaveLength(1);
  });

  it('knows a device by either way in', async () => {
    const withPasskey = async (visitorId: string) => {
      const options = await request(app.getHttpServer())
        .post('/api/v1/auth/passkey/login-options')
        .send({})
        .expect(201);
      await request(app.getHttpServer())
        .post('/api/v1/auth/passkey/login-verify')
        .set('user-agent', CHROME)
        .send({
          visitorId,
          authenticationResponse: passkey.answer(options.body.challenge, rp),
        })
        .expect(200);
    };

    await withPasskey(account.visitorId);
    expect(told).toEqual([]);
    await withPasskey('device-of-the-passkey');
    expect(told).toEqual([{ to: account.email, userAgent: CHROME }]);
    await signIn('device-of-the-passkey');
    expect(told).toHaveLength(1);
  });

  it('finds a device new for one of the sign-ins it sends together', async () => {
    const found = await Promise.all(
      Array.from({ length: 8 }, () =>
        devices.recordLogin(userId, { visitorId: 'at-once' }),
      ),
    );
    expect(found.filter(Boolean)).toHaveLength(1);
  });
});
