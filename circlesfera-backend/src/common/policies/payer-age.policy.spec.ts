import { ErrorCode } from '@circlesfera/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  assertIdentityForBadge,
  assertPayerOfAge,
} from './payer-age.policy.js';

// `rejected`: whether a promotion of theirs stands rejected for their age.
const db = (user: object | null, rejected = false) =>
  ({
    user: { findUnique: vi.fn().mockResolvedValue(user) },
    promotion: {
      findFirst: vi.fn().mockResolvedValue(rejected ? { id: 'p1' } : null),
    },
  }) as any;

// A date of birth this many years ago, a little past the birthday.
const yearsAgo = (years: number) => {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years);
  d.setDate(d.getDate() - 2);
  return d;
};

describe('assertPayerOfAge', () => {
  it('lets someone 18 or older pay by the date of birth given at sign-up, with no document', async () => {
    const reader = db({ dateOfBirth: yearsAgo(30) });
    await expect(assertPayerOfAge(reader, 'u1')).resolves.toBeUndefined();
    expect(reader.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'u1' },
      select: { dateOfBirth: true, dateOfBirthVerified: true },
    });
  });

  it.each([
    ['under 18', { dateOfBirth: yearsAgo(17) }],
    ['with no date of birth', { dateOfBirth: null }],
    ['gone', null],
  ])('refuses someone %s, saying the age', async (_case, user) => {
    await expect(assertPayerOfAge(db(user), 'u1')).rejects.toMatchObject({
      errorCode: ErrorCode.PAYER_UNDER_AGE,
      response: expect.objectContaining({ details: { minAge: 18 } }),
    });
  });

  describe('after a promotion rejected because whoever paid was under 18', () => {
    const typed = { dateOfBirth: yearsAgo(30), dateOfBirthVerified: false };

    it('asks for a document before anything else is paid for', async () => {
      const reader = db(typed, true);
      await expect(assertPayerOfAge(reader, 'u1')).rejects.toMatchObject({
        errorCode: ErrorCode.PAYER_AGE_PROOF_REQUIRED,
        status: 403,
      });
      // Not one overturned on appeal.
      expect(reader.promotion.findFirst).toHaveBeenCalledWith({
        where: {
          userId: 'u1',
          rejectionRule: 'BUYER_UNDER_18',
          rejectionOverturnedAt: null,
        },
        select: { id: true },
      });
    });

    it('lets them pay once the date of birth comes from a document', async () => {
      const user = { ...typed, dateOfBirthVerified: true };
      await expect(
        assertPayerOfAge(db(user, true), 'u1'),
      ).resolves.toBeUndefined();
    });

    it('says the age when the document shows less', async () => {
      const user = { dateOfBirth: yearsAgo(17), dateOfBirthVerified: true };
      await expect(
        assertPayerOfAge(db(user, true), 'u1'),
      ).rejects.toMatchObject({ errorCode: ErrorCode.PAYER_UNDER_AGE });
    });

    it('lets them pay when none stands', async () => {
      await expect(assertPayerOfAge(db(typed), 'u1')).resolves.toBeUndefined();
    });
  });
});

describe('assertIdentityForBadge', () => {
  it('asks nothing for what carries no verified badge, as the add-on', async () => {
    const reader = db(null);
    await expect(
      assertIdentityForBadge(reader, 'u1', ['studio_pro']),
    ).resolves.toBeUndefined();
    expect(reader.user.findUnique).not.toHaveBeenCalled();
  });

  it('lets a person with a verified identity buy a plan with the badge', async () => {
    const reader = db({ identityVerifiedAt: new Date('2026-01-01') });
    await expect(
      assertIdentityForBadge(reader, 'u1', ['verified_badge']),
    ).resolves.toBeUndefined();
    expect(reader.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'u1' },
      select: { identityVerifiedAt: true },
    });
  });

  it.each([
    ['with no verified identity', { identityVerifiedAt: null }],
    ['gone', null],
  ])(
    'refuses a plan with the badge to someone %s, so the app offers the verification',
    async (_case, user) => {
      await expect(
        assertIdentityForBadge(db(user), 'u1', ['verified_badge']),
      ).rejects.toMatchObject({
        errorCode: ErrorCode.IDENTITY_VERIFICATION_REQUIRED,
      });
    },
  );
});
