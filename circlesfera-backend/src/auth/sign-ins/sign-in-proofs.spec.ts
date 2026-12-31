import * as argon2 from 'argon2';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRedis } from '../../common/testing/fake-redis.js';
import {
  PASSWORD_CHANGE_TRIES_PER_WINDOW,
  PasswordChangeLimit,
} from '../password-change-limit.js';
import { SignInProofs } from './sign-in-proofs.js';

const PASSWORD = 'Current-Password-1';

describe('SignInProofs', () => {
  const prisma = {
    signIn: { findFirst: vi.fn() },
    $queryRaw: vi.fn(),
    refreshToken: { count: vi.fn() },
    secondStepReset: { count: vi.fn(), findFirst: vi.fn() },
  };
  const passkeys = { provesSignIn: vi.fn() };
  const session = { userId: 'u-1', signInId: 's-1', sessionId: 'open' };
  let password: string;
  let redis: FakeRedis;
  let proofs: SignInProofs;

  const outcome = (proof: object) =>
    proofs.assert(session, proof).then(
      () => 'proven',
      (error: { status?: number; errorCode?: string }) =>
        `${error.status} ${error.errorCode}`,
    );

  beforeEach(async () => {
    vi.clearAllMocks();
    prisma.refreshToken.count.mockResolvedValue(1);
    prisma.secondStepReset.count.mockResolvedValue(0);
    prisma.secondStepReset.findFirst.mockResolvedValue(null);
    // A light hash: what one check costs is not what these tests are about.
    password ??= await argon2.hash(PASSWORD, {
      memoryCost: 1024,
      timeCost: 2,
      parallelism: 1,
    });
    prisma.signIn.findFirst.mockResolvedValue({
      id: 's-1',
      email: 'main@example.com',
      password,
      passwordResetRequiredAt: null,
    });
    redis = new FakeRedis();
    proofs = new SignInProofs(
      prisma as never,
      passkeys as never,
      new PasswordChangeLimit(redis as never),
    );
  });

  it('gives what was begun only while the password is the one that was proven', async () => {
    const begin = vi.fn(async () => 'begun');
    const run = (proof: object) => proofs.whileProven(session, proof, begin);
    prisma.$queryRaw
      .mockResolvedValueOnce([{ id: 's-1' }])
      .mockResolvedValueOnce([]);

    await expect(run({ currentPassword: PASSWORD })).resolves.toBe('begun');
    const [sql, ...values] = prisma.$queryRaw.mock.calls[0];
    // It waits for a password that is being written.
    expect(sql.join('?')).toContain('FOR SHARE');
    expect(values).toEqual(['s-1', password]);
    // Another password was written while it was being made.
    await expect(run({ currentPassword: PASSWORD })).rejects.toMatchObject({
      errorCode: 'SIGN_IN_PROOF_INVALID',
    });
    expect(begin).toHaveBeenCalledTimes(2);

    await expect(run({ currentPassword: 'wrong' })).rejects.toMatchObject({
      errorCode: 'SIGN_IN_PROOF_INVALID',
    });
    expect(begin).toHaveBeenCalledTimes(2);
  });

  it.each([{}, { currentPassword: '' }])(
    'refuses a session alone, before anything is looked at',
    async (proof) => {
      expect(await outcome(proof)).toBe('400 SIGN_IN_PROOF_REQUIRED');
      expect(prisma.signIn.findFirst).not.toHaveBeenCalled();
    },
  );

  it('takes no proof for a session that was closed', async () => {
    prisma.refreshToken.count.mockResolvedValue(0);

    expect(await outcome({ currentPassword: PASSWORD })).toBe(
      '409 SESSION_NOT_KNOWN',
    );
    expect(prisma.refreshToken.count.mock.calls[0][0].where).toMatchObject({
      userId: 'u-1',
      familyId: 'open',
      isRevoked: false,
    });
    expect(prisma.signIn.findFirst).not.toHaveBeenCalled();
  });

  it('accepts the password of the sign-in of the session, looked for inside its account', async () => {
    expect(await outcome({ currentPassword: PASSWORD })).toBe('proven');
    expect(prisma.signIn.findFirst.mock.calls[0][0].where).toEqual({
      userId: 'u-1',
      id: 's-1',
    });
  });

  it('refuses a wrong password with 400: not 401, which reads as an expired session, nor 403, which the app sends again', async () => {
    expect(await outcome({ currentPassword: 'wrong' })).toBe(
      '400 SIGN_IN_PROOF_INVALID',
    );
  });

  it('checks no more passwords after a few wrong ones, not even the right one, and still takes a passkey', async () => {
    for (let i = 0; i < PASSWORD_CHANGE_TRIES_PER_WINDOW; i++) {
      await outcome({ currentPassword: 'wrong' });
    }
    passkeys.provesSignIn.mockResolvedValue(true);

    expect(await outcome({ currentPassword: PASSWORD })).toBe(
      '429 PASSWORD_TRIES_SPENT',
    );
    expect(await outcome({ passkeyAssertion: { id: 'cred-1' } })).toBe(
      'proven',
    );
  });

  const ended = (endedBy: string) => ({
    state: 'STOPPED',
    endedBy,
    afterObjection: false,
    createdAt: new Date(),
  });

  it('takes a passkey again once its person stopped the request to remove them', async () => {
    prisma.secondStepReset.findFirst.mockResolvedValue(ended('LINK'));
    passkeys.provesSignIn.mockResolvedValue(true);
    expect(await outcome({ passkeyAssertion: { id: 'cred-1' } })).toBe(
      'proven',
    );
  });

  it.each([
    ['support has a request open to remove them', 1, null],
    ['that was objected to', 0, ended('SETTINGS')],
  ])(
    'takes no passkey while %s, and still takes the password',
    async (_, open, last) => {
      prisma.secondStepReset.count.mockResolvedValue(open);
      prisma.secondStepReset.findFirst.mockResolvedValue(last);
      passkeys.provesSignIn.mockResolvedValue(true);

      expect(await outcome({ passkeyAssertion: { id: 'cred-1' } })).toBe(
        '409 PASSKEYS_PROVE_NOTHING',
      );
      expect(passkeys.provesSignIn).not.toHaveBeenCalled();
      expect(prisma.secondStepReset.count.mock.calls[0][0].where).toMatchObject(
        {
          signInId: 's-1',
          removesPasskeys: true,
        },
      );
      expect(await outcome({ currentPassword: PASSWORD })).toBe('proven');
    },
  );

  it('no longer takes a passkey for proven once support has a request to remove them, and still the password', async () => {
    passkeys.provesSignIn.mockResolvedValue(true);
    prisma.$queryRaw.mockResolvedValue([{ id: 's-1' }]);
    const still = async (proof: object) => {
      prisma.secondStepReset.count.mockResolvedValue(0);
      const proven = await proofs.assert(session, proof);
      prisma.secondStepReset.count.mockResolvedValue(1);
      return proofs.assertStill(prisma as never, proven);
    };

    await expect(
      still({ passkeyAssertion: { id: 'cred-1' } }),
    ).rejects.toMatchObject({ errorCode: 'PASSKEYS_PROVE_NOTHING' });
    await expect(still({ currentPassword: PASSWORD })).resolves.toBeUndefined();
  });

  it('gives the tries back with the right password', async () => {
    await outcome({ currentPassword: 'wrong' });
    await outcome({ currentPassword: PASSWORD });

    expect(redis.keys()).toEqual([]);
  });

  it('takes no password that has to be reset, right or not', async () => {
    prisma.signIn.findFirst.mockResolvedValue({
      id: 's-1',
      email: 'main@example.com',
      password,
      passwordResetRequiredAt: new Date(),
    });

    expect(await outcome({ currentPassword: PASSWORD })).toBe(
      '409 PASSWORD_RESET_REQUIRED',
    );
  });

  it('accepts a passkey of the sign-in of the session, and refuses one that does not prove it', async () => {
    const assertion = { id: 'cred-1' };
    passkeys.provesSignIn.mockResolvedValueOnce(true);
    expect(await outcome({ passkeyAssertion: assertion })).toBe('proven');
    expect(passkeys.provesSignIn).toHaveBeenCalledWith(
      { userId: 'u-1', signInId: 's-1', email: 'main@example.com' },
      assertion,
    );

    passkeys.provesSignIn.mockResolvedValueOnce(false);
    expect(await outcome({ passkeyAssertion: assertion })).toBe(
      '400 SIGN_IN_PROOF_INVALID',
    );
  });

  it('refuses when the session has no sign-in', async () => {
    prisma.signIn.findFirst.mockResolvedValue(null);

    expect(await outcome({ currentPassword: PASSWORD })).toBe(
      '400 SIGN_IN_PROOF_INVALID',
    );
  });
});
