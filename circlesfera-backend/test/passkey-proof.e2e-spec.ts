import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { AppModule } from '../src/app.module.js';
import {
  PASSWORD_CHANGE_TRIES_PER_WINDOW,
  PasswordChangeLimit,
} from '../src/auth/password-change-limit.js';
import { softwarePasskey } from '../src/common/testing/software-passkey.js';
import { EmailService } from '../src/email/email.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

// Who may add and remove a passkey, against the real server, database and
// Redis: the person of the session, proven with the password or a passkey of
// its sign-in; and what a password reset by email does to the passkeys.
describe('Proof to change passkeys (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let csrfToken: string;
  let csrfCookie: string;
  let cookies: string[];
  let owner = { userId: '', signInId: '' };
  let otherSignInId = '';

  const rp = { rpID: 'localhost', origin: 'http://localhost:5173' };
  const id = uniqueSuffix();
  const account = {
    email: `pk_proof_${id}@example.com`,
    password: 'Password123!',
    username: `pk_proof_${id}`,
    dateOfBirth: '1990-01-15',
  };

  const send = (verb: 'post' | 'delete', path: string) =>
    request(app.getHttpServer())
      [verb](`/api/v1/auth/${path}`)
      .set('Cookie', cookies)
      .set('x-csrf-token', csrfToken);
  const keep = async (signInId: string) => {
    const passkey = softwarePasskey();
    const row = await prisma.passkey.create({
      data: {
        userId: owner.userId,
        signInId,
        credentialID: passkey.id,
        publicKey: passkey.publicKey,
        counter: BigInt(0),
      },
      select: { id: true },
    });
    return { ...passkey, row: row.id };
  };
  const passkeysOf = (signInId: string) =>
    prisma.passkey.count({ where: { signInId } });
  const signIn = async (password: string) => {
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({ identifier: account.email, password })
      .expect(200);
    cookies = [
      csrfCookie,
      ...((login.get('Set-Cookie') as string[]) || []).map(
        (c) => c.split(';')[0],
      ),
    ];
  };

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    await app.init();
    prisma = app.get(PrismaService);

    const csrfRes = await request(app.getHttpServer()).get(
      '/api/v1/csrf-token',
    );
    csrfToken = csrfRes.body.csrfToken;
    csrfCookie =
      ((csrfRes.get('Set-Cookie') as string[]) || []).find((c) =>
        c.startsWith('x-csrf-token='),
      ) || '';
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send(account)
      .expect(201);
    await signIn(account.password);
    const own = await prisma.signIn.findUniqueOrThrow({
      where: { email: account.email },
      select: { id: true, userId: true },
    });
    owner = { userId: own.userId, signInId: own.id };
    const other = await prisma.signIn.create({
      data: {
        userId: own.userId,
        email: `pk_proof_other_${id}@example.com`,
        password: 'hash',
      },
      select: { id: true },
    });
    otherSignInId = other.id;
  });

  beforeEach(async () => {
    await prisma.passkey.deleteMany({ where: { userId: owner.userId } });
    await app.get(PasswordChangeLimit).clear(owner.signInId);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: account.email } });
    await app.close();
  });

  it('begins to add a passkey for no session alone', async () => {
    const alone = await send('post', 'passkey/register-options').expect(400);
    expect(alone.body.errorCode).toBe('SIGN_IN_PROOF_REQUIRED');

    const wrong = await send('post', 'passkey/register-options')
      .send({ currentPassword: 'AnotherPassword1!' })
      .expect(400);
    expect(wrong.body.errorCode).toBe('SIGN_IN_PROOF_INVALID');

    await expect(
      prisma.passkeyChallenge.count({ where: { userId: owner.userId } }),
    ).resolves.toBe(0);
  });

  it('removes a passkey with the password, for whoever has none at hand', async () => {
    const { row } = await keep(owner.signInId);

    await send('delete', `passkey/${row}`).expect(400);
    await send('delete', `passkey/${row}`)
      .send({ currentPassword: 'AnotherPassword1!' })
      .expect(400);
    await expect(passkeysOf(owner.signInId)).resolves.toBe(1);

    await send('delete', `passkey/${row}`)
      .send({ currentPassword: account.password })
      .expect(200);
    await expect(passkeysOf(owner.signInId)).resolves.toBe(0);
  });

  it('removes one with a passkey of that sign-in, and not with that of another', async () => {
    const { row } = await keep(owner.signInId);
    const mine = await keep(owner.signInId);
    const ofAnother = await keep(otherSignInId);
    const removeWith = async (passkey: typeof mine) => {
      const options = await send('post', 'passkey/step-up-options').expect(201);
      return send('delete', `passkey/${row}`).send({
        passkeyAssertion: passkey.answer(options.body.challenge, rp),
      });
    };

    expect((await removeWith(ofAnother)).status).toBe(400);
    await expect(passkeysOf(owner.signInId)).resolves.toBe(2);

    expect((await removeWith(mine)).status).toBe(200);
    await expect(passkeysOf(owner.signInId)).resolves.toBe(1);
  });

  it('checks only a few passwords, then none, right or wrong', async () => {
    for (let i = 0; i < PASSWORD_CHANGE_TRIES_PER_WINDOW; i++) {
      await send('post', 'passkey/register-options')
        .send({ currentPassword: 'AnotherPassword1!' })
        .expect(400);
    }

    const spent = await send('post', 'passkey/register-options')
      .send({ currentPassword: account.password })
      .expect(429);
    expect(spent.body.errorCode).toBe('PASSWORD_TRIES_SPENT');
  });

  it('a password reset by email keeps the passkeys, or removes those of that sign-in when asked, and ends what was begun', async () => {
    const mail = vi
      .spyOn(app.get(EmailService), 'sendPasswordResetEmail')
      .mockResolvedValue(undefined as never);
    const reset = async (newPassword: string, removePasskeys?: boolean) => {
      const token = `reset-${newPassword}-${id}`;
      await prisma.signIn.update({
        where: { id: owner.signInId },
        data: {
          resetToken: token,
          resetTokenExpires: new Date(Date.now() + 60_000),
        },
      });
      await send('post', 'reset-password')
        .send({ token, newPassword, removePasskeys })
        .expect((res) => {
          expect(res.status).toBeLessThan(300);
        });
    };
    await keep(owner.signInId);
    await keep(otherSignInId);
    const begun = await send('post', 'passkey/register-options')
      .send({ currentPassword: account.password })
      .expect(201);

    await reset('Second-Password-7');
    await expect(passkeysOf(owner.signInId)).resolves.toBe(1);
    // The session goes on for a few minutes with the access it had: not even
    // so is the passkey it had begun to add stored.
    await send('post', 'passkey/register-verify')
      .send({
        registrationResponse: softwarePasskey().register(
          begun.body.challenge,
          rp,
        ),
      })
      .expect((res) => {
        expect(res.status).toBeGreaterThanOrEqual(400);
      });
    await expect(passkeysOf(owner.signInId)).resolves.toBe(1);

    await reset('Third-Password-8', true);
    await expect(passkeysOf(owner.signInId)).resolves.toBe(0);
    await expect(passkeysOf(otherSignInId)).resolves.toBe(1);

    await signIn('Third-Password-8');
    mail.mockRestore();
  });
});
