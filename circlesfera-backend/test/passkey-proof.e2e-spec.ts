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
import { holdSignIn } from '../src/auth/two-factor/second-step-reset-rules.js';
import { softwarePasskey } from '../src/common/testing/software-passkey.js';
import { AccountEmailsService } from '../src/email/account-emails.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';
import { untilBlockedBy } from './utils/until-blocked-by.js';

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
  let passwordHash = '';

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
  // Waits until as many challenges of the sign-in are there: what a request in
  // progress has done so far.
  const challengesAre = async (expected: number) => {
    const count = () =>
      prisma.passkeyChallenge.count({ where: { signInId: owner.signInId } });
    for (let i = 0; i < 400 && (await count()) !== expected; i++) {
      await new Promise((done) => setTimeout(done, 25));
    }
    expect(await count()).toBe(expected);
  };
  // Waits until a request waits for what a transaction has written: whatever
  // it reads after that, it reads once the transaction has ended.
  const isWaitedFor = async (
    tx: Pick<PrismaService, '$queryRaw'>,
  ): Promise<void> => {
    const [{ pid }] = await tx.$queryRaw<
      { pid: number }[]
    >`SELECT pg_backend_pid() AS pid`;
    expect(await untilBlockedBy(prisma, pid), 'nothing waited').toBe(true);
  };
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
    const own = await prisma.signIn.findUniqueOrThrow({
      where: { email: account.email },
      select: { id: true, userId: true, password: true },
    });
    passwordHash = own.password;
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

  // Each begins with the password of the account and a session of its own,
  // whatever another did to them.
  beforeEach(async () => {
    await prisma.passkey.deleteMany({ where: { userId: owner.userId } });
    await prisma.passkeyChallenge.deleteMany({
      where: { userId: owner.userId },
    });
    await prisma.secondStepReset.deleteMany({
      where: { signInId: owner.signInId },
    });
    await app.get(PasswordChangeLimit).clear(owner.signInId);
    await prisma.signIn.update({
      where: { id: owner.signInId },
      data: { password: passwordHash },
    });
    await signIn(account.password);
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

  it('begins to add one with a passkey of that sign-in, once', async () => {
    const mine = await keep(owner.signInId);
    const options = await send('post', 'passkey/step-up-options').expect(201);
    const passkeyAssertion = mine.answer(options.body.challenge, rp);
    const begin = () =>
      send('post', 'passkey/register-options').send({ passkeyAssertion });

    const begun = await begin();
    expect(begun.status).toBe(201);
    expect(begun.body.challenge).toEqual(expect.any(String));
    expect((await begin()).body.errorCode).toBe('SIGN_IN_PROOF_INVALID');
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
      .spyOn(app.get(AccountEmailsService), 'sendPasswordResetEmail')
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
      const res = await send('post', 'reset-password')
        .send({ token, newPassword, removePasskeys })
        .expect(200);
      return res.body as { passkeysKept: boolean };
    };
    await keep(owner.signInId);
    await keep(otherSignInId);
    const begun = await send('post', 'passkey/register-options')
      .send({ currentPassword: account.password })
      .expect(201);

    await reset('Second-Password-7');
    await expect(passkeysOf(owner.signInId)).resolves.toBe(1);
    // The passkey it had begun to add is not stored, and the session closed,
    // which goes on for a few minutes with the access it had, proves nothing.
    await send('post', 'passkey/register-verify')
      .send({
        registrationResponse: softwarePasskey().register(
          begun.body.challenge,
          rp,
        ),
      })
      .expect(400);
    const late = await send('post', 'passkey/register-options')
      .send({ currentPassword: 'Second-Password-7' })
      .expect(409);
    expect(late.body.errorCode).toBe('SESSION_NOT_KNOWN');
    await expect(passkeysOf(owner.signInId)).resolves.toBe(1);

    // With a second step, the link alone does not remove what counts as one
    // but for what was added lately.
    const old = await prisma.passkey.findFirstOrThrow({
      where: { signInId: owner.signInId },
      select: { id: true },
    });
    await prisma.passkey.update({
      where: { id: old.id },
      data: { createdAt: new Date(Date.now() - 31 * 24 * 3600 * 1000) },
    });
    await keep(owner.signInId);
    const secondStep = (isTwoFactorEnabled: boolean) =>
      prisma.signIn.update({
        where: { id: owner.signInId },
        data: { isTwoFactorEnabled },
      });
    await secondStep(true);
    await expect(reset('Other-Password-9', true)).resolves.toMatchObject({
      passkeysKept: true,
    });
    await expect(
      prisma.passkey.findMany({
        where: { signInId: owner.signInId },
        select: { id: true },
      }),
    ).resolves.toEqual([old]);
    await secondStep(false);

    await expect(reset('Third-Password-8', true)).resolves.toMatchObject({
      passkeysKept: false,
    });
    await expect(passkeysOf(owner.signInId)).resolves.toBe(0);
    await expect(passkeysOf(otherSignInId)).resolves.toBe(1);

    mail.mockRestore();
  });

  it('stores no passkey that is answered while a new password is being written', async () => {
    const begun = await send('post', 'passkey/register-options')
      .send({ currentPassword: account.password })
      .expect(201);
    let answer: Promise<request.Response> | undefined;

    // As a reset writes it: the sign-in first, then the end of its sessions.
    await prisma.$transaction(async (tx) => {
      await tx.signIn.update({
        where: { id: owner.signInId },
        data: { passwordResetByEmailAt: new Date() },
      });
      answer = send('post', 'passkey/register-verify')
        .send({
          registrationResponse: softwarePasskey().register(
            begun.body.challenge,
            rp,
          ),
        })
        .then((res) => res);
      // It is past everything but storing the passkey.
      await challengesAre(0);
      await isWaitedFor(tx);
      await tx.refreshToken.deleteMany({ where: { userId: owner.userId } });
    });

    expect((await answer)?.status).toBe(409);
    await expect(passkeysOf(owner.signInId)).resolves.toBe(0);
  });

  // As staff write it, with the sign-in held.
  const askToRemove = (
    tx: Pick<PrismaService, 'secondStepReset'>,
    state: 'UNCONFIRMED' | 'STOPPED' = 'UNCONFIRMED',
  ) =>
    tx.secondStepReset.create({
      data: {
        signInId: owner.signInId,
        checks: ['DATE_OF_BIRTH'],
        note: 'x',
        removesPasskeys: true,
        confirmBy: new Date(Date.now() + 60_000),
        state,
        ...(state === 'STOPPED'
          ? { endedAt: new Date(), endedBy: 'SETTINGS' }
          : { tokenHash: uniqueSuffix() }),
      },
    });

  it('adds none while support has a request open to remove them, not even one begun before', async () => {
    const begun = await send('post', 'passkey/register-options')
      .send({ currentPassword: account.password })
      .expect(201);
    let answer: Promise<request.Response> | undefined;
    await prisma.$transaction(async (tx) => {
      await holdSignIn(tx, owner.signInId);
      answer = send('post', 'passkey/register-verify')
        .send({
          registrationResponse: softwarePasskey().register(
            begun.body.challenge,
            rp,
          ),
        })
        .then((res) => res);
      await challengesAre(0);
      await isWaitedFor(tx);
      await askToRemove(tx);
    });

    const answered = await answer;
    expect(answered?.status).toBe(409);
    expect(answered?.body.errorCode).toBe('PASSKEYS_IN_QUESTION');
    const again = await send('post', 'passkey/register-options').send({
      currentPassword: account.password,
    });
    expect(again.body.errorCode).toBe('PASSKEYS_IN_QUESTION');
    await expect(passkeysOf(owner.signInId)).resolves.toBe(0);
  });

  it('removes none with a passkey while a request to remove them is being started', async () => {
    const mine = await keep(owner.signInId);
    const options = await send('post', 'passkey/step-up-options').expect(201);
    let answer: Promise<request.Response> | undefined;
    await prisma.$transaction(async (tx) => {
      await holdSignIn(tx, owner.signInId);
      answer = send('delete', `passkey/${mine.row}`)
        .send({ passkeyAssertion: mine.answer(options.body.challenge, rp) })
        .then((res) => res);
      await challengesAre(0);
      await isWaitedFor(tx);
      await askToRemove(tx);
    });

    expect((await answer)?.body.errorCode).toBe('PASSKEYS_PROVE_NOTHING');
    await expect(passkeysOf(owner.signInId)).resolves.toBe(1);
  });

  it('takes the password and no passkey once somebody objected to removing them', async () => {
    const mine = await keep(owner.signInId);
    await askToRemove(prisma, 'STOPPED');
    const options = await send('post', 'passkey/step-up-options').expect(201);

    const refused = await send('post', 'passkey/register-options').send({
      passkeyAssertion: mine.answer(options.body.challenge, rp),
    });
    expect(refused.body.errorCode).toBe('PASSKEYS_PROVE_NOTHING');
    await send('post', 'passkey/register-options')
      .send({ currentPassword: account.password })
      .expect(201);
  });

  // The session that changes the password stays open, so its being open does
  // not stop a passkey begun with the old one.
  it.each([
    ['begins none', 'passkey/register-options', 'SIGN_IN_PROOF_INVALID'],
    ['stores none', 'passkey/register-verify', 'PASSKEY_NOT_ADDED'],
  ])(
    '%s while that same session changes the password',
    async (_, path, code) => {
      const isBeginning = path === 'passkey/register-options';
      const proof = { currentPassword: account.password };
      const begun = isBeginning
        ? null
        : await send('post', 'passkey/register-options')
            .send(proof)
            .expect(201);
      let answer: Promise<request.Response> | undefined;

      await prisma.$transaction(async (tx) => {
        await tx.signIn.update({
          where: { id: owner.signInId },
          data: { password: 'another-hash' },
        });
        // The one already begun is taken by its answer before it can be ended.
        if (isBeginning) {
          await tx.passkeyChallenge.deleteMany({
            where: { signInId: owner.signInId },
          });
        }
        answer = send('post', path)
          .send(
            begun
              ? {
                  registrationResponse: softwarePasskey().register(
                    begun.body.challenge,
                    rp,
                  ),
                }
              : proof,
          )
          .then((res) => res);
        // Begun or taken, with the old password in both cases.
        await challengesAre(isBeginning ? 1 : 0);
        await isWaitedFor(tx);
      });
      const res = await answer;

      expect(res?.status).toBe(400);
      expect(res?.body.errorCode).toBe(code);
      await expect(passkeysOf(owner.signInId)).resolves.toBe(0);
    },
  );
});
