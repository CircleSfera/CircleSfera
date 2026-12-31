import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { generateSecret, generateSync } from 'otplib';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { CryptoService } from '../src/common/services/crypto.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

// The second step of a sign-in against the real server and database: a new
// secret is made only while it is off, and it is turned on or off only on
// the secret its code was checked with, whatever another request writes
// meanwhile. A mocked database cannot see one write waiting for another.
describe('Two-step verification of a sign-in (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let crypto: CryptoService;
  let csrfToken: string;
  let cookies: string[];
  let signInId = '';
  let otherSignInId = '';
  const databaseUrl = process.env.DATABASE_URL ?? '';

  const id = uniqueSuffix();
  const account = {
    email: `second_step_${id}@example.com`,
    password: 'Password123!',
    username: `second_${id}`,
    dateOfBirth: '1990-01-15',
  };

  const post = (path: string, body: object = {}) =>
    request(app.getHttpServer())
      .post(`/api/v1/2fa/${path}`)
      .set('Cookie', cookies)
      .set('x-csrf-token', csrfToken)
      .send(body);
  const me = { currentPassword: account.password };
  const codeOf = (secret: string) => ({
    twoFactorAuthenticationCode: generateSync({ secret }),
  });
  const held = (of: string) =>
    prisma.signIn.findUniqueOrThrow({
      where: { id: of },
      select: {
        isTwoFactorEnabled: true,
        twoFactorSecret: true,
        twoFactorLastTimeStep: true,
      },
    });
  const keep = (twoFactorSecret: string | null, isTwoFactorEnabled: boolean) =>
    prisma.signIn.update({
      where: { id: signInId },
      data: {
        twoFactorSecret,
        isTwoFactorEnabled,
        twoFactorLastTimeStep: null,
      },
    });

  // Sends `answer` while another transaction has written on the sign-in and
  // not ended, and ends it once the answer's own write waits for it.
  const whileAnotherWrites = async (
    sql: string,
    values: unknown[],
    answer: () => request.Test,
  ): Promise<request.Response> => {
    const other = new pg.Client({ connectionString: databaseUrl });
    await other.connect();
    try {
      const {
        rows: [{ pid }],
      } = await other.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await other.query('BEGIN');
      await other.query(sql, values);
      const answered = answer().then((res) => res);
      let waiting = false;
      for (let i = 0; i < 400 && !waiting; i++) {
        const blocked = await prisma.$queryRaw<unknown[]>`
          SELECT 1 FROM pg_stat_activity
          WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
        waiting = blocked.length > 0;
        if (!waiting) await new Promise((r) => setTimeout(r, 25));
      }
      await other.query(waiting ? 'COMMIT' : 'ROLLBACK');
      const res = await answered;
      expect(waiting, 'no write waited for the other').toBe(true);
      return res;
    } finally {
      await other.end();
    }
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
    crypto = app.get(CryptoService, { strict: false });

    const csrfRes = await request(app.getHttpServer()).get(
      '/api/v1/csrf-token',
    );
    csrfToken = csrfRes.body.csrfToken;
    const csrfCookie =
      ((csrfRes.get('Set-Cookie') as string[]) || []).find((c) =>
        c.startsWith('x-csrf-token='),
      ) || '';
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send(account)
      .expect(201);
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Cookie', [csrfCookie])
      .set('x-csrf-token', csrfToken)
      .send({ identifier: account.email, password: account.password })
      .expect(200);
    cookies = [
      csrfCookie,
      ...((login.get('Set-Cookie') as string[]) || []).map(
        (c) => c.split(';')[0],
      ),
    ];
    const signIn = await prisma.signIn.findUniqueOrThrow({
      where: { email: account.email },
      select: { id: true, userId: true },
    });
    signInId = signIn.id;
    const other = await prisma.signIn.create({
      data: {
        userId: signIn.userId,
        email: `second_step_other_${id}@example.com`,
        password: 'not-a-hash',
      },
      select: { id: true },
    });
    otherSignInId = other.id;
  });

  beforeEach(async () => {
    await keep(null, false);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: account.email } });
    await app.close();
  });

  it('is set up, turned on and off on the sign-in of the session only', async () => {
    await post('generate', me).expect(201);
    const made = await held(signInId);
    expect(made.twoFactorSecret).toContain(':');
    const secret = crypto.decrypt(made.twoFactorSecret!);

    const used = codeOf(secret);
    await post('turn-on', used).expect(200);
    await expect(held(signInId)).resolves.toMatchObject({
      isTwoFactorEnabled: true,
      twoFactorSecret: made.twoFactorSecret,
    });

    // The code just used is not taken again; one not used yet is.
    await post('turn-off', used).expect(400);
    await prisma.signIn.update({
      where: { id: signInId },
      data: { twoFactorLastTimeStep: null },
    });
    await post('turn-off', codeOf(secret)).expect(200);
    await expect(held(signInId)).resolves.toMatchObject({
      isTwoFactorEnabled: false,
      twoFactorSecret: null,
    });

    await expect(held(otherSignInId)).resolves.toEqual({
      isTwoFactorEnabled: false,
      twoFactorSecret: null,
      twoFactorLastTimeStep: null,
    });
  });

  it('is not set up by an open session alone', async () => {
    const alone = await post('generate').expect(400);
    expect(alone.body.errorCode).toBe('SIGN_IN_PROOF_REQUIRED');
    const wrong = await post('generate', {
      currentPassword: 'AnotherPassword1!',
    }).expect(400);
    expect(wrong.body.errorCode).toBe('SIGN_IN_PROOF_INVALID');

    await expect(held(signInId)).resolves.toMatchObject({
      twoFactorSecret: null,
    });
  });

  it('makes no new secret while it is on, and keeps the one in use', async () => {
    const stored = crypto.encrypt(generateSecret());
    await keep(stored, true);

    const res = await post('generate', me).expect(409);

    expect(res.body.errorCode).toBe('TWO_FACTOR_ALREADY_ON');
    await expect(held(signInId)).resolves.toMatchObject({
      isTwoFactorEnabled: true,
      twoFactorSecret: stored,
    });
  });

  it('makes no new secret when it is turned on while asked for', async () => {
    const stored = crypto.encrypt(generateSecret());
    await keep(stored, false);

    const res = await whileAnotherWrites(
      'UPDATE sign_ins SET "isTwoFactorEnabled" = true WHERE id = $1',
      [signInId],
      () => post('generate', me),
    );

    expect(res.status).toBe(409);
    expect(res.body.errorCode).toBe('TWO_FACTOR_ALREADY_ON');
    await expect(held(signInId)).resolves.toMatchObject({
      isTwoFactorEnabled: true,
      twoFactorSecret: stored,
    });
  });

  it.each([
    ['on', 'turn-on', false],
    ['off', 'turn-off', true],
  ])(
    'is not turned %s with the code of a secret replaced meanwhile',
    async (_, path, isOn) => {
      const secret = generateSecret();
      await keep(crypto.encrypt(secret), isOn);
      const replaced = crypto.encrypt(generateSecret());

      const res = await whileAnotherWrites(
        'UPDATE sign_ins SET "twoFactorSecret" = $2 WHERE id = $1',
        [signInId, replaced],
        () => post(path, codeOf(secret)),
      );

      expect(res.status).toBe(400);
      expect(res.body.errorCode).toBe('TWO_FACTOR_CODE_INVALID');
      // Not even the code is taken: the secret there now never saw it.
      await expect(held(signInId)).resolves.toEqual({
        isTwoFactorEnabled: isOn,
        twoFactorSecret: replaced,
        twoFactorLastTimeStep: null,
      });
    },
  );

  it('is set up again after a new password: what was begun is over', async () => {
    await post('generate', me).expect(201);
    const secret = crypto.decrypt((await held(signInId)).twoFactorSecret!);
    const change = (currentPassword: string, newPassword: string) =>
      request(app.getHttpServer())
        .post('/api/v1/auth/change-password')
        .set('Cookie', cookies)
        .set('x-csrf-token', csrfToken)
        .send({ currentPassword, newPassword })
        .expect(200);
    await change(account.password, 'Second-Password-7');

    const res = await post('turn-on', codeOf(secret)).expect(409);
    expect(res.body.errorCode).toBe('TWO_FACTOR_SETUP_ENDED');
    await expect(held(signInId)).resolves.toMatchObject({
      isTwoFactorEnabled: false,
      twoFactorSecret: null,
    });

    // One that is on stays on, with the same secret.
    const stored = crypto.encrypt(secret);
    await keep(stored, true);
    await change('Second-Password-7', account.password);
    await expect(held(signInId)).resolves.toMatchObject({
      isTwoFactorEnabled: true,
      twoFactorSecret: stored,
    });
  });

  it('begins nothing with a password that is being changed, and leaves what was begun with the new one', async () => {
    const { password } = await prisma.signIn.findUniqueOrThrow({
      where: { id: signInId },
      select: { password: true },
    });
    const newer = crypto.encrypt(generateSecret());

    const res = await whileAnotherWrites(
      'UPDATE sign_ins SET password = $1, "twoFactorSecret" = $2 WHERE id = $3',
      ['another-hash', newer, signInId],
      () => post('generate', me),
    );
    await prisma.signIn.update({
      where: { id: signInId },
      data: { password },
    });

    expect(res.status).toBe(400);
    expect(res.body.errorCode).toBe('SIGN_IN_PROOF_INVALID');
    await expect(held(signInId)).resolves.toMatchObject({
      twoFactorSecret: newer,
    });
  });

  it('encrypts a secret kept from before they were when it is turned on, and removes it when turned off', async () => {
    const plain = generateSecret();
    await keep(plain, false);

    await post('turn-on', codeOf(plain)).expect(200);
    const on = await held(signInId);
    expect(on.isTwoFactorEnabled).toBe(true);
    expect(crypto.decrypt(on.twoFactorSecret!)).toBe(plain);
    expect(on.twoFactorSecret).not.toBe(plain);

    await keep(plain, true);
    await post('turn-off', codeOf(plain)).expect(200);
    await expect(held(signInId)).resolves.toMatchObject({
      isTwoFactorEnabled: false,
      twoFactorSecret: null,
    });
  });

  it('is neither set up nor turned on by a session that was closed', async () => {
    const secret = generateSecret();
    const stored = crypto.encrypt(secret);
    await keep(stored, false);
    const open = { signInId, isRevoked: false };
    const { count } = await prisma.refreshToken.updateMany({
      where: open,
      data: { isRevoked: true },
    });
    expect(count).toBeGreaterThan(0);

    for (const refused of [
      await post('generate', me),
      await post('turn-on', codeOf(secret)),
    ]) {
      expect(refused.status).toBe(409);
      expect(refused.body.errorCode).toBe('SESSION_NOT_KNOWN');
    }
    await expect(held(signInId)).resolves.toEqual({
      isTwoFactorEnabled: false,
      twoFactorSecret: stored,
      twoFactorLastTimeStep: null,
    });
  });
});
