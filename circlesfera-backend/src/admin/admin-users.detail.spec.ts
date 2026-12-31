import { describe, expect, it, vi } from 'vitest';
import { AdminUsersService } from './admin-users.service.js';

const DAY = new Date('2027-01-10T00:00:00.000Z');

// The account as the database has it: more than what staff are sent.
const ROW: Record<string, unknown> = {
  id: 'user-1',
  email: 'ana@example.com',
  isActive: true,
  isRootBanned: false,
  role: 'USER',
  createdAt: DAY,
  updatedAt: DAY,
  dateOfBirth: new Date('1990-01-15'),
  dateOfBirthVerified: true,
  identityVerifiedAt: DAY,
  stripeIdentitySessionId: 'vs_1',
  stripeCustomerId: 'cus_1',
  botLabeledAt: null,
  signupIp: '203.0.113.1',
  lastIp: '203.0.113.2',
  signupIpHash: 'hash-1',
  lastIpHash: 'hash-2',
  profiles: [
    {
      id: 'p1',
      username: 'ana',
      fullName: 'Ana',
      accountType: 'PERSONAL',
      verificationLevel: 'BASIC',
      isAccountBanned: false,
      suspendedUntil: null,
      suspensionCause: null,
      posts: [],
      strikes: [],
      _count: { posts: 2 },
    },
    {
      id: 'p2',
      username: 'ana.shop',
      fullName: 'Ana Shop',
      accountType: 'BUSINESS',
      verificationLevel: 'BUSINESS',
      isAccountBanned: false,
      suspendedUntil: null,
      suspensionCause: null,
      posts: [],
      strikes: [],
      _count: { posts: 0 },
    },
  ],
  linkedAdminIdentities: [],
};

describe('AdminUsersService: the detail of an account', () => {
  it('has what the staff screens show of the account and nothing else, the date of birth least of all', async () => {
    const prisma = {
      user: {
        // Answers what it is asked for, as the database does.
        findUniqueOrThrow: vi.fn(async ({ select }: { select?: object }) =>
          Object.fromEntries(
            Object.entries(ROW).filter(([key]) => !select || key in select),
          ),
        ),
      },
      report: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
      },
    };
    const none = {} as never;
    const service = new AdminUsersService(
      prisma as never,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
    );

    const detail = await service.getUserDetail('user-1');

    expect(Object.keys(detail).sort()).toEqual([
      '_count',
      'botLabeledAt',
      'createdAt',
      'email',
      'id',
      'identityVerifiedAt',
      'isActive',
      'lastIp',
      'posts',
      'profile',
      'profiles',
      'reports',
      'role',
      'signupIp',
      'strikeCount',
      'strikes',
      'stripeIdentitySessionId',
    ]);
    expect(detail).toMatchObject({
      email: 'ana@example.com',
      lastIp: '203.0.113.2',
      profile: { username: 'ana' },
      _count: { posts: 2 },
    });
    // The kind and the badge are of each Profile, not of the account.
    const standing = {
      isAccountBanned: false,
      suspendedUntil: null,
      suspensionCause: null,
    };
    expect(detail.profiles).toEqual([
      {
        id: 'p1',
        username: 'ana',
        fullName: 'Ana',
        accountType: 'PERSONAL',
        verificationLevel: 'BASIC',
        ...standing,
      },
      {
        id: 'p2',
        username: 'ana.shop',
        fullName: 'Ana Shop',
        accountType: 'BUSINESS',
        verificationLevel: 'BUSINESS',
        ...standing,
      },
    ]);
    expect(JSON.stringify(detail)).not.toMatch(/1990|OfBirth|hash-|cus_1/);
  });
});
