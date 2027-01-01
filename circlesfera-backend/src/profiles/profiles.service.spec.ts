import { NEW_USERNAME_RULE_MESSAGE } from '@circlesfera/shared';
import { getQueueToken } from '@nestjs/bullmq';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppException } from '../common/errors/app.exception.js';
import { LISTED_POST } from '../common/policies/removed-content.policy.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { sealNumbers } from '../company-verification/company-numbers.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { StoredFilesService } from '../uploads/services/stored-files.service.js';
import { AccountErasureService } from '../users/account-erasure.service.js';
import { OwnProfilesService } from './own-profiles.service.js';
import { ProfileEditingService } from './profile-editing.service.js';
import { ProfileNamesService } from './profile-names.service.js';
import { ProfilesService } from './profiles.service.js';

// What Prisma throws, through the Postgres adapter, when a unique index
// refuses a row.
function uniqueViolation(index: string) {
  return Object.assign(new Error(`Unique constraint failed: ${index}`), {
    code: 'P2002',
    meta: {
      modelName: 'Profile',
      driverAdapterError: {
        cause: { kind: 'UniqueConstraintViolation', constraint: { index } },
      },
    },
  });
}

// The service that keeps company numbers encrypted, with a test key.
const crypto = new CryptoService({
  get: (key: string) => (key === 'ENCRYPTION_KEY' ? 'k'.repeat(40) : undefined),
} as never);

// Every file in these tests is the sending Profile's own unless a test says so.
const mockStoredFiles = {
  assertOwnedBy: vi.fn().mockResolvedValue(undefined),
  record: vi.fn().mockResolvedValue(undefined),
};

describe('ProfilesService', () => {
  let profiles: ProfilesService;
  let names: ProfileNamesService;
  let editing: ProfileEditingService;
  let own: OwnProfilesService;

  const mockPrismaService: any = {
    $transaction: vi.fn((cb: any) => cb(mockPrismaService)),
    $executeRaw: vi.fn().mockResolvedValue(1),
    // The row read again, and held, in the transaction that renames: the
    // name the last profile.findUnique gave, unless a test says otherwise.
    $queryRaw: vi.fn(async () => {
      const profile =
        await mockPrismaService.profile.findUnique.mock.results.at(-1)?.value;
      return profile ? [{ username: profile.username }] : [];
    }),
    storedFile: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    companyVerification: {
      findFirst: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    profileMember: {
      findUnique: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn(),
    },
    profile: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    user: {
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn(),
      findUnique: vi.fn(),
    },
    platformSubscription: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    block: {
      findFirst: vi.fn(),
    },
    post: { count: vi.fn() },
    follow: { count: vi.fn() },
    media: {
      create: vi.fn().mockResolvedValue({ id: 'media-1' }),
    },
    place: { upsert: vi.fn(), findUnique: vi.fn() },
    placeTranslation: { upsert: vi.fn() },
  };

  const mockCacheManager = {
    get: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
  };

  const mockAiQueue = {
    add: vi.fn().mockResolvedValue(undefined),
  };

  const mockAccountErasure = {
    scheduleDeletion: vi.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProfilesService,
        ProfileNamesService,
        ProfileEditingService,
        OwnProfilesService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: StoredFilesService, useValue: mockStoredFiles },
        { provide: CACHE_MANAGER, useValue: mockCacheManager },
        { provide: getQueueToken('ai-processing'), useValue: mockAiQueue },
        { provide: AccountErasureService, useValue: mockAccountErasure },
        { provide: CryptoService, useValue: crypto },
      ],
    }).compile();

    profiles = module.get(ProfilesService);
    names = module.get(ProfileNamesService);
    editing = module.get(ProfileEditingService);
    own = module.get(OwnProfilesService);
    vi.clearAllMocks();
    mockPrismaService.post.count.mockResolvedValue(0);
    mockPrismaService.follow.count.mockResolvedValue(0);
  });

  describe('getProfile', () => {
    it('should return cached profile if available', async () => {
      const cached = { id: 'p-1', username: 'cacheduser', bio: 'Cached bio' };
      mockCacheManager.get.mockResolvedValue(cached);

      const result = await profiles.getProfile('cacheduser');
      expect(mockCacheManager.get).toHaveBeenCalledWith('profile:cacheduser');
      // The company mark is read fresh, never from the cache.
      expect(result).toEqual({
        ...cached,
        verifiedCompany: false,
        _count: { posts: 0, followers: 0, following: 0 },
      });
    });

    // A username is found whatever its case: the view read at /ana for "Ana"
    // is stored under the key a change to "Ana" drops.
    it('caches a profile read in another case under the key its changes drop', async () => {
      mockCacheManager.get.mockResolvedValue(null);
      mockPrismaService.block.findFirst.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'p-ana',
        userId: 'u-ana',
        username: 'Ana',
        verificationLevel: 'BASIC',
        accountType: 'PERSONAL',
        privacyLevel: 'PUBLIC',
        suspendedUntil: null,
        user: { id: 'u-ana', createdAt: new Date(), isActive: true },
        signIn: null,
        _count: { posts: 0, followers: 0, following: 0, strikes: 0 },
      });

      await profiles.getProfile('ANA');

      expect(mockCacheManager.get).toHaveBeenCalledWith('profile:ana');
      expect(mockCacheManager.set).toHaveBeenCalledWith(
        'profile:ana',
        expect.anything(),
        600000,
      );
    });

    it('should throw NotFoundException if profile is not found in cache or DB', async () => {
      mockCacheManager.get.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue(null);

      await expect(profiles.getProfile('nonexistent')).rejects.toThrow(
        AppException,
      );
    });

    it('throws NotFoundException (not Forbidden) when the viewer blocked the author, cached path', async () => {
      const cached = { id: 'p-target', username: 'cacheduser' };
      mockCacheManager.get.mockResolvedValue(cached);
      mockPrismaService.block.findFirst.mockResolvedValue({ id: 'block-1' });

      await expect(
        profiles.getProfile('cacheduser', 'p-viewer'),
      ).rejects.toThrow(AppException);
      expect(mockPrismaService.block.findFirst).toHaveBeenCalledWith({
        where: {
          OR: [
            { blockerId: 'p-viewer', blockedId: 'p-target' },
            { blockerId: 'p-target', blockedId: 'p-viewer' },
          ],
        },
        select: { id: true },
      });
    });

    it('throws NotFoundException when the author blocked the viewer, DB path', async () => {
      mockCacheManager.get.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'p-target',
        userId: 'u-target',
        username: 'dbuser',
        verificationLevel: 'BASIC',
        accountType: 'PERSONAL',
        suspendedUntil: null,
        user: null,
        _count: { posts: 0, followers: 0, following: 0 },
      });
      mockPrismaService.platformSubscription.findMany.mockResolvedValue([]);
      mockPrismaService.block.findFirst.mockResolvedValue({ id: 'block-2' });

      await expect(profiles.getProfile('dbuser', 'p-viewer')).rejects.toThrow(
        AppException,
      );
      expect(mockCacheManager.set).not.toHaveBeenCalled();
    });

    it("says whether the Profile's email is confirmed from its own sign-in", async () => {
      mockCacheManager.get.mockResolvedValue(null);
      mockPrismaService.block.findFirst.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'p-target',
        userId: 'u-target',
        username: 'dbuser',
        verificationLevel: 'BASIC',
        accountType: 'PERSONAL',
        privacyLevel: 'PUBLIC',
        suspendedUntil: null,
        user: { id: 'u-target', createdAt: new Date(), isActive: true },
        signIn: { emailVerified: new Date() },
        _count: { posts: 0, followers: 0, following: 0, strikes: 0 },
      });

      const result = (await profiles.getProfile('dbuser')) as unknown as {
        emailConfirmed: boolean;
      };

      expect(result.emailConfirmed).toBe(true);
      // Only the answer is public, not the sign-in or when it was verified.
      expect(result).not.toHaveProperty('signIn');
      expect(mockPrismaService.profile.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            signIn: { select: { emailVerified: true } },
          }),
        }),
      );
    });

    it('tells nobody who the person behind a Profile is, how it was sanctioned or how it is set up', async () => {
      mockCacheManager.get.mockResolvedValue(null);
      mockPrismaService.block.findFirst.mockResolvedValue(null);
      mockPrismaService.platformSubscription.findMany.mockResolvedValue([]);
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'p-target',
        userId: 'u-target',
        signInId: 'si-target',
        username: 'dbuser',
        fullName: 'Ana',
        bio: 'Hi',
        verificationLevel: 'BASIC',
        accountType: 'PERSONAL',
        privacyLevel: 'PUBLIC',
        isAccountBanned: true,
        accountBanReason: 'What staff wrote',
        banStrikeId: 'strike-1',
        suspensionStrikeId: 'strike-2',
        suspensionCause: 'STRIKES',
        sanctionedAt: new Date(),
        suspendedUntil: null,
        strikeCount: 2,
        pushNotifications: true,
        pushMessages: false,
        avatarMediaId: 'media-1',
        coverMediaId: 'media-2',
        createdAt: new Date('2026-02-03T00:00:00.000Z'),
        user: {
          id: 'u-target',
          createdAt: new Date('2020-01-01T00:00:00.000Z'),
          isActive: true,
        },
        signIn: { emailVerified: null },
        _count: { posts: 3, followers: 4, following: 5, strikes: 1 },
      });

      const result = await profiles.getProfile('dbuser');

      for (const hidden of [
        'userId',
        'signInId',
        'user',
        'signIn',
        'isAccountBanned',
        'accountBanReason',
        'banStrikeId',
        'suspensionStrikeId',
        'suspensionCause',
        'sanctionedAt',
        'suspendedUntil',
        'pushNotifications',
        'pushMessages',
        'avatarMediaId',
        'coverMediaId',
      ]) {
        expect(result).not.toHaveProperty(hidden);
      }
      expect(result).toMatchObject({
        id: 'p-target',
        username: 'dbuser',
        fullName: 'Ana',
        bio: 'Hi',
        strikeCount: 1,
        accountStanding: expect.any(String),
        _count: { posts: 3, followers: 4, following: 5 },
      });
      expect(result._count).not.toHaveProperty('strikes');
      // Dated by the Profile, not by the person's sign-up.
      expect(result.joinedAt).toBe('2026-02-03T00:00:00.000Z');
      // What is cached is the same closed view, without the company mark,
      // which is read fresh on every view.
      const { verifiedCompany, ...cachedView } = result;
      expect(verifiedCompany).toBe(false);
      expect(mockCacheManager.set.mock.calls[0][1]).toEqual(cachedView);
    });

    describe('business presentation', () => {
      const row = (accountType: string) => ({
        id: 'p-shop',
        userId: 'u-shop',
        username: 'shop',
        verificationLevel: 'BASIC',
        accountType,
        privacyLevel: 'PUBLIC',
        businessCategory: 'CAFE_BAKERY',
        creatorCategory: 'MUSICIAN',
        contactEmail: 'hola@shop.es',
        contactPhone: '+34600111222',
        businessPlace: {
          id: 'place-1',
          name: 'Calle Mayor 1',
          fullName: 'Calle Mayor 1, Madrid',
          latitude: 40.41,
          longitude: -3.7,
        },
        createdAt: new Date(),
        user: { id: 'u-shop', isActive: true },
        signIn: { emailVerified: null },
        _count: { posts: 0, followers: 0, following: 0, strikes: 0 },
      });

      it('shows the category, contact and address of a Business Profile', async () => {
        mockCacheManager.get.mockResolvedValue(null);
        mockPrismaService.block.findFirst.mockResolvedValue(null);
        mockPrismaService.platformSubscription.findMany.mockResolvedValue([]);
        mockPrismaService.profile.findFirst.mockResolvedValue(row('BUSINESS'));

        const result = await profiles.getProfile('shop');

        expect(result).toMatchObject({
          businessCategory: 'CAFE_BAKERY',
          contactEmail: 'hola@shop.es',
          contactPhone: '+34600111222',
          businessPlace: { id: 'place-1', name: 'Calle Mayor 1' },
        });
      });

      it.each(['PERSONAL', 'CREATOR'])(
        'hides them while the Profile is %s',
        async (accountType) => {
          mockCacheManager.get.mockResolvedValue(null);
          mockPrismaService.block.findFirst.mockResolvedValue(null);
          mockPrismaService.platformSubscription.findMany.mockResolvedValue([]);
          mockPrismaService.profile.findFirst.mockResolvedValue(
            row(accountType),
          );

          const result = await profiles.getProfile('shop');

          expect(result).toMatchObject({
            businessCategory: null,
            contactEmail: null,
            contactPhone: null,
            businessPlace: null,
          });
        },
      );

      it.each([
        ['CREATOR', 'MUSICIAN'],
        ['BUSINESS', null],
        ['PERSONAL', null],
      ])(
        'shows the creator category only while the Profile is a Creator (%s)',
        async (accountType, shown) => {
          mockCacheManager.get.mockResolvedValue(null);
          mockPrismaService.block.findFirst.mockResolvedValue(null);
          mockPrismaService.platformSubscription.findMany.mockResolvedValue([]);
          mockPrismaService.profile.findFirst.mockResolvedValue(
            row(accountType),
          );

          const result = await profiles.getProfile('shop');

          expect(result).toMatchObject({ creatorCategory: shown });
        },
      );
    });

    it('cuts a view cached before the list of fields was closed', async () => {
      mockCacheManager.get.mockResolvedValue({
        id: 'p-target',
        username: 'cacheduser',
        userId: 'u-target',
        user: { id: 'u-target', createdAt: '2026-01-01' },
        accountBanReason: 'What staff wrote',
        _count: { posts: 1, followers: 2, following: 3, strikes: 1 },
      });

      await expect(profiles.getProfile('cacheduser')).resolves.toEqual({
        id: 'p-target',
        username: 'cacheduser',
        _count: { posts: 0, followers: 0, following: 0 },
        verifiedCompany: false,
      });
    });

    it('counts posts and follows again on every read, whatever the cached view says', async () => {
      mockCacheManager.get.mockResolvedValue({
        id: 'p-target',
        username: 'cacheduser',
        strikeCount: 1,
        _count: { posts: 1, followers: 2, following: 3 },
      });
      mockPrismaService.post.count.mockResolvedValue(4);
      mockPrismaService.follow.count.mockImplementation(
        ({ where }: { where: { followingId?: string } }) =>
          Promise.resolve(where.followingId ? 5 : 6),
      );

      const result = await profiles.getProfile('cacheduser');

      expect(result._count).toEqual({ posts: 4, followers: 5, following: 6 });
      expect(result.strikeCount).toBe(1);
      // The same posts and follows as the first read counts.
      expect(mockPrismaService.post.count).toHaveBeenCalledWith({
        where: {
          profileId: 'p-target',
          ...LISTED_POST,
          scheduledStatus: 'PUBLISHED',
        },
      });
      expect(mockPrismaService.follow.count).toHaveBeenCalledWith({
        where: { followingId: 'p-target', status: 'ACCEPTED' },
      });
      expect(mockPrismaService.follow.count).toHaveBeenCalledWith({
        where: { followerId: 'p-target', status: 'ACCEPTED' },
      });
    });

    it('returns the profile normally when there is no block', async () => {
      const cached = { id: 'p-target', username: 'cacheduser' };
      mockCacheManager.get.mockResolvedValue(cached);
      mockPrismaService.block.findFirst.mockResolvedValue(null);

      const result = await profiles.getProfile('cacheduser', 'p-viewer');
      expect(result).toEqual({
        ...cached,
        verifiedCompany: false,
        _count: { posts: 0, followers: 0, following: 0 },
      });
    });

    it('skips the block check when the viewer is looking at their own profile', async () => {
      const cached = { id: 'p-self', username: 'cacheduser' };
      mockCacheManager.get.mockResolvedValue(cached);

      const result = await profiles.getProfile('cacheduser', 'p-self');
      expect(result).toEqual({
        ...cached,
        verifiedCompany: false,
        _count: { posts: 0, followers: 0, following: 0 },
      });
      expect(mockPrismaService.block.findFirst).not.toHaveBeenCalled();
    });

    it('skips the block check entirely when there is no authenticated viewer', async () => {
      const cached = { id: 'p-target', username: 'cacheduser' };
      mockCacheManager.get.mockResolvedValue(cached);

      const result = await profiles.getProfile('cacheduser');
      expect(result).toEqual({
        ...cached,
        verifiedCompany: false,
        _count: { posts: 0, followers: 0, following: 0 },
      });
      expect(mockPrismaService.block.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('checkUsernameAvailability', () => {
    it('should return available true if username is free and valid', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValue(null);

      const result = await names.checkUsernameAvailability('newuser');
      expect(result).toEqual({
        available: true,
        message: 'Username is available',
      });
    });

    it('should return available false if username exists', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValue({ id: 'p-1' });

      const result = await names.checkUsernameAvailability('existinguser');
      expect(result).toEqual({
        available: false,
        message: 'This username is already taken',
      });
    });

    it('should return available false if username format is invalid', async () => {
      const result = await names.checkUsernameAvailability('a');
      expect(result.available).toBe(false);
    });

    // A Profile's page is circlesfera.com/<username>: a name of an address
    // of the site is never free.
    it.each(['explore', 'Pricing', 'api', 'robots.txt'])(
      'says %s is reserved without reading the database',
      async (name) => {
        const result = await names.checkUsernameAvailability(name);
        expect(result).toEqual({
          available: false,
          message: 'This username is reserved',
        });
        expect(mockPrismaService.profile.findFirst).not.toHaveBeenCalled();
      },
    );

    // As Instagram: a new name does not start or end with a dot, nor hold
    // two dots in a row.
    it.each(['.ana', 'ana.', 'an..a'])(
      'says %s is not valid without reading the database',
      async (name) => {
        const result = await names.checkUsernameAvailability(name);
        expect(result).toEqual({
          available: false,
          message: NEW_USERNAME_RULE_MESSAGE,
        });
        expect(mockPrismaService.profile.findFirst).not.toHaveBeenCalled();
      },
    );

    it('says an.a is available', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValue(null);

      const result = await names.checkUsernameAvailability('an.a');
      expect(result.available).toBe(true);
    });
  });

  describe('updateProfile', () => {
    it('refuses to rename a Profile to a name of an address of the site', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-1',
        username: 'ana',
      });

      await expect(
        editing.updateProfile('p-1', { username: 'Explore' }),
      ).rejects.toMatchObject({
        status: 400,
        errorCode: 'USERNAME_RESERVED',
        message: 'This username is reserved',
      });
      expect(mockPrismaService.profile.update).not.toHaveBeenCalled();
    });

    it('lets a Profile that already has such a name keep it', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-1',
        username: 'explore',
        avatar: null,
      });
      // The next check after the name: reaching it proves the name passed.
      mockStoredFiles.assertOwnedBy.mockRejectedValueOnce(
        new Error('NEXT_CHECK'),
      );

      await expect(
        editing.updateProfile('p-1', {
          username: 'explore',
          avatar: '/uploads/new.jpg',
        }),
      ).rejects.toThrow('NEXT_CHECK');
    });

    describe('one /ana, whatever the case', () => {
      // The Profile as saved with the name it was given.
      const savedAs = (username: string) => ({
        id: 'p-1',
        userId: 'u-1',
        username,
        privacyLevel: 'PUBLIC',
        user: {},
        _count: { followers: 0, following: 0 },
      });

      // The answers set here, used or not, never reach another test.
      afterEach(() => {
        mockPrismaService.profile.findFirst.mockReset();
      });

      it('refuses ANA while another Profile is ana', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue({
          id: 'p-1',
          username: 'bob',
        });
        // The database holds ana, of another Profile.
        mockPrismaService.profile.findFirst.mockResolvedValue({ id: 'p-2' });

        const refusal = await editing
          .updateProfile('p-1', { username: 'ANA' })
          .catch((error: unknown) => error);

        expect(refusal).toBeInstanceOf(AppException);
        expect((refusal as AppException).getStatus()).toBe(400);
        expect((refusal as AppException).getResponse()).toMatchObject({
          errorCode: 'USERNAME_TAKEN',
          message: 'This username is already taken',
        });
        expect(mockPrismaService.profile.findFirst).toHaveBeenCalledWith({
          where: {
            username: { in: ['ANA'], mode: 'insensitive' },
            id: { not: 'p-1' },
          },
          select: { id: true },
        });
        expect(mockPrismaService.profile.update).not.toHaveBeenCalled();
      });

      it('lets ana become Ana: it is still the same /ana', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue({
          id: 'p-1',
          username: 'ana',
        });
        // The database holds only ana, this Profile: found unless left out.
        // Asked before the transaction and again in it.
        const onlyAna = ({ where }: { where: { id?: { not?: string } } }) =>
          Promise.resolve(where.id?.not === 'p-1' ? null : { id: 'p-1' });
        mockPrismaService.profile.findFirst
          .mockImplementationOnce(onlyAna)
          .mockImplementationOnce(onlyAna);
        mockPrismaService.profile.update.mockResolvedValue(savedAs('Ana'));

        const result = await editing.updateProfile('p-1', { username: 'Ana' });

        expect(result.username).toBe('Ana');
        expect(mockPrismaService.profile.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { id: 'p-1' },
            data: expect.objectContaining({ username: 'Ana' }),
          }),
        );
      });

      it('checks the name again under its lock, in the transaction that renames', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue({
          id: 'p-1',
          username: 'bob',
        });
        // Free when first asked; taken by a rename that committed while
        // this one waited for the lock.
        mockPrismaService.profile.findFirst
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 'p-2' });

        await expect(
          editing.updateProfile('p-1', { username: 'ana' }),
        ).rejects.toMatchObject({ message: 'This username is already taken' });
        expect(mockPrismaService.$executeRaw).toHaveBeenCalledTimes(1);
        expect(
          mockPrismaService.$executeRaw.mock.calls[0][0].join('?'),
        ).toContain('pg_advisory_xact_lock');
        expect(mockPrismaService.profile.update).not.toHaveBeenCalled();
      });

      it('writes nothing, not even whether the Profile is private, when the name is refused under the lock', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue({
          id: 'p-1',
          username: 'bob',
          privacyLevel: 'PUBLIC',
        });
        mockPrismaService.profile.findFirst
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 'p-2' });

        await expect(
          editing.updateProfile('p-1', { username: 'ana', isPrivate: true }),
        ).rejects.toMatchObject({ message: 'This username is already taken' });
        // The privacy is not written before the name is checked under the
        // lock, so the refusal leaves the Profile as it was.
        expect(mockPrismaService.profile.update).not.toHaveBeenCalled();
      });

      it('makes the Profile private in the same transaction as the rest of the change', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue({
          id: 'p-1',
          username: 'bob',
          privacyLevel: 'PUBLIC',
        });
        mockPrismaService.profile.findFirst.mockResolvedValue(null);
        mockPrismaService.profile.update.mockResolvedValue(savedAs('ana'));
        // The writes made while the transaction runs.
        const inTransaction: unknown[] = [];
        mockPrismaService.$transaction.mockImplementationOnce(
          async (cb: (tx: unknown) => unknown) => {
            const before = mockPrismaService.profile.update.mock.calls.length;
            const result = await cb(mockPrismaService);
            inTransaction.push(
              ...mockPrismaService.profile.update.mock.calls.slice(before),
            );
            return result;
          },
        );

        await editing.updateProfile('p-1', {
          username: 'ana',
          isPrivate: true,
        });

        expect(inTransaction).toContainEqual([
          { where: { id: 'p-1' }, data: { privacyLevel: 'PRIVATE' } },
        ]);
        expect(mockPrismaService.profile.update).toHaveBeenCalledTimes(2);
      });

      it('renames to a free name and drops the cached view of both names', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue({
          id: 'p-1',
          username: 'ana',
        });
        mockPrismaService.profile.findFirst.mockResolvedValue(null);
        mockPrismaService.profile.update.mockResolvedValue(savedAs('Bea'));

        const result = await editing.updateProfile('p-1', { username: 'Bea' });

        expect(result.username).toBe('Bea');
        expect(mockPrismaService.profile.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ username: 'Bea' }),
          }),
        );
        // /bea may still hold the view of a Profile that had the name.
        expect(mockCacheManager.del).toHaveBeenCalledWith('profile:ana');
        expect(mockCacheManager.del).toHaveBeenCalledWith('profile:bea');
      });

      // A writer that skipped the lock took BEA after the check: the unique
      // index on lower(username) refuses the rename, and the answer is the
      // one the check gives, never a server error.
      it.each(['profiles_username_lower_key', 'profiles_username_key'])(
        'answers a rename the index %s refuses as the name being taken',
        async (index) => {
          mockPrismaService.profile.findUnique.mockResolvedValue({
            id: 'p-1',
            username: 'ana',
          });
          mockPrismaService.profile.findFirst.mockResolvedValue(null);
          mockPrismaService.profile.update.mockRejectedValueOnce(
            uniqueViolation(index),
          );

          await expect(
            editing.updateProfile('p-1', { username: 'Bea' }),
          ).rejects.toMatchObject({
            errorCode: 'USERNAME_TAKEN',
            message: 'This username is already taken',
          });
          expect(mockCacheManager.del).not.toHaveBeenCalledWith('profile:bea');
        },
      );

      it('lets any other refusal of the database through as it is', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue({
          id: 'p-1',
          username: 'ana',
        });
        mockPrismaService.profile.findFirst.mockResolvedValue(null);
        const other = uniqueViolation('profiles_businessPlaceId_key');
        mockPrismaService.profile.update.mockRejectedValueOnce(other);

        await expect(
          editing.updateProfile('p-1', { username: 'Bea' }),
        ).rejects.toBe(other);
      });
    });

    it.each(['.ana', 'ana.', 'an..a'])(
      'refuses to rename a Profile to %s',
      async (username) => {
        mockPrismaService.profile.findUnique.mockResolvedValue({
          id: 'p-1',
          username: 'ana',
        });

        await expect(
          editing.updateProfile('p-1', { username }),
        ).rejects.toMatchObject({ message: NEW_USERNAME_RULE_MESSAGE });
        expect(mockPrismaService.profile.update).not.toHaveBeenCalled();
      },
    );

    // Two changes at once: one renames ana. to bea and commits while the
    // other, which read ana. and sends it back as it was, waits. That one
    // would give bea the old name ana., which no new name may be.
    it('refuses an old name sent back as it was once the Profile has been renamed meanwhile', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-1',
        username: 'ana.',
        avatar: null,
      });
      mockPrismaService.$queryRaw.mockResolvedValueOnce([{ username: 'bea' }]);

      await expect(
        editing.updateProfile('p-1', { username: 'ana.', fullName: 'Ana' }),
      ).rejects.toMatchObject({ message: NEW_USERNAME_RULE_MESSAGE });
      expect(mockPrismaService.$queryRaw.mock.calls[0][0].join('?')).toContain(
        'FOR UPDATE',
      );
      expect(mockPrismaService.profile.update).not.toHaveBeenCalled();
    });

    it('writes nothing for a Profile gone between the read and the write', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-1',
        username: 'ana',
        avatar: null,
      });
      mockPrismaService.$queryRaw.mockResolvedValueOnce([]);

      await expect(
        editing.updateProfile('p-1', { username: 'ana' }),
      ).rejects.toMatchObject({ message: 'Profile not found' });
      expect(mockPrismaService.profile.update).not.toHaveBeenCalled();
    });

    it('still lets a renamed-meanwhile Profile take its own name in other case', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-1',
        username: 'ana.',
        avatar: null,
      });
      mockPrismaService.$queryRaw.mockResolvedValueOnce([{ username: 'Ana.' }]);
      mockPrismaService.profile.update.mockResolvedValue({
        id: 'p-1',
        username: 'ana.',
        privacyLevel: 'PUBLIC',
      });

      await editing.updateProfile('p-1', { username: 'ana.' });

      expect(mockPrismaService.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ username: 'ana.' }),
        }),
      );
    });

    it('lets a Profile already called ana. keep its name and save other fields', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-1',
        username: 'ana.',
        avatar: null,
      });
      // The next check after the name: reaching it proves the name passed.
      mockStoredFiles.assertOwnedBy.mockRejectedValueOnce(
        new Error('NEXT_CHECK'),
      );

      await expect(
        editing.updateProfile('p-1', {
          username: 'ana.',
          avatar: '/uploads/new.jpg',
        }),
      ).rejects.toThrow('NEXT_CHECK');
    });

    it('checks only a new photo: the one it has is sent back as it is', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        avatar: '/uploads/kept.jpg',
      });
      mockStoredFiles.assertOwnedBy.mockRejectedValueOnce(
        new Error('FILE_NOT_OWNED'),
      );

      await expect(
        editing.updateProfile('p-1', { avatar: '/uploads/theirs.jpg' }),
      ).rejects.toThrow('FILE_NOT_OWNED');
      expect(mockStoredFiles.assertOwnedBy).toHaveBeenCalledWith('p-1', [
        '/uploads/theirs.jpg',
      ]);
      expect(mockPrismaService.profile.update).not.toHaveBeenCalled();
    });

    describe('profile colour', () => {
      // The Profile, and the features its plans give now.
      const stored = (verificationLevel: string) => {
        const features: Record<string, string[]> = {
          BASIC: [],
          VERIFIED: ['verified_badge'],
          PREMIUM: ['verified_badge', 'no_promoted_content', 'profile_colour'],
          ELITE: ['verified_badge', 'profile_colour'],
          BUSINESS: ['verified_badge', 'profile_colour'],
        };
        mockPrismaService.platformSubscription.findMany = vi
          .fn()
          .mockResolvedValue(
            features[verificationLevel].length > 0
              ? [{ plan: { features: features[verificationLevel] } }]
              : [],
          );
        return {
          id: 'p-1',
          userId: 'u-1',
          username: 'testuser',
          verificationLevel:
            verificationLevel === 'PREMIUM' ? 'VERIFIED' : verificationLevel,
        };
      };
      const saved = {
        id: 'p-1',
        userId: 'u-1',
        username: 'testuser',
        privacyLevel: 'PUBLIC',
        user: {},
        _count: { followers: 0, following: 0 },
      };

      it.each(['BASIC', 'VERIFIED'])(
        'refuses a colour for a Profile whose plan does not include it (%s)',
        async (level) => {
          mockPrismaService.profile.findUnique.mockResolvedValue(stored(level));
          mockPrismaService.profile.update.mockClear();

          await expect(
            editing.updateProfile('p-1', { accentColor: 'teal' }),
          ).rejects.toMatchObject({ status: 403 });
          expect(mockPrismaService.profile.update).not.toHaveBeenCalled();
        },
      );

      it.each(['PREMIUM', 'ELITE', 'BUSINESS'])(
        'saves the colour of a Profile on the %s plan',
        async (level) => {
          mockPrismaService.profile.findUnique.mockResolvedValue(stored(level));
          mockPrismaService.profile.update.mockResolvedValue(saved);

          await editing.updateProfile('p-1', { accentColor: 'teal' });

          expect(mockPrismaService.profile.update).toHaveBeenLastCalledWith(
            expect.objectContaining({
              data: expect.objectContaining({ accentColor: 'teal' }),
            }),
          );
        },
      );

      it('lets any Profile go back to the colour of the app', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue(stored('BASIC'));
        mockPrismaService.profile.update.mockResolvedValue(saved);

        await editing.updateProfile('p-1', { accentColor: null });

        expect(mockPrismaService.profile.update).toHaveBeenLastCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ accentColor: null }),
          }),
        );
      });
    });

    describe('business presentation', () => {
      const stored = (accountType: string) => ({
        id: 'p-1',
        userId: 'u-1',
        username: 'shop',
        verificationLevel: 'BASIC',
        accountType,
      });
      const saved = {
        id: 'p-1',
        userId: 'u-1',
        username: 'shop',
        privacyLevel: 'PUBLIC',
        user: {},
        _count: { followers: 0, following: 0 },
      };
      const place = {
        mapboxId: 'mb-1',
        name: 'Calle Mayor 1',
        fullName: 'Calle Mayor 1, Madrid',
        latitude: 40.41,
        longitude: -3.7,
      };

      it.each([
        { businessCategory: 'CAFE_BAKERY' as const },
        { contactEmail: 'hola@shop.es' },
        { contactPhone: '+34600111222' },
        { businessPlace: place },
      ])('refuses %o on a Profile that is not a Business', async (dto) => {
        mockPrismaService.profile.findUnique.mockResolvedValue(
          stored('CREATOR'),
        );
        mockPrismaService.profile.update.mockClear();

        await expect(editing.updateProfile('p-1', dto)).rejects.toMatchObject({
          status: 403,
        });
        expect(mockPrismaService.profile.update).not.toHaveBeenCalled();
      });

      it('lets any Profile remove them', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue(
          stored('PERSONAL'),
        );
        mockPrismaService.profile.update.mockResolvedValue(saved);

        await editing.updateProfile('p-1', {
          businessCategory: null,
          contactEmail: null,
          contactPhone: null,
          businessPlace: null,
        });

        expect(mockPrismaService.profile.update).toHaveBeenLastCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              businessCategory: null,
              contactEmail: null,
              contactPhone: null,
              businessPlaceId: null,
            }),
          }),
        );
      });

      it('saves them on a Profile becoming a Business in the same change', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue(
          stored('CREATOR'),
        );
        mockPrismaService.profile.update.mockResolvedValue(saved);
        mockPrismaService.profileMember.updateMany.mockResolvedValue({
          count: 0,
        });

        await editing.updateProfile('p-1', {
          accountType: 'BUSINESS',
          businessCategory: 'SHOP',
        });

        expect(mockPrismaService.profile.update).toHaveBeenLastCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              accountType: 'BUSINESS',
              businessCategory: 'SHOP',
            }),
          }),
        );
        // Its company verification ends or stands again with its kind, and
        // only its own.
        expect(
          mockPrismaService.companyVerification.updateMany.mock.calls.map(
            (call: unknown[]) => call[0],
          ),
        ).toEqual([
          {
            where: {
              profileId: 'p-1',
              status: 'APPROVED',
              endedAt: null,
              OR: [
                { profileId: null },
                { profile: { is: { accountType: { not: 'BUSINESS' } } } },
              ],
            },
            data: { endedAt: expect.any(Date) },
          },
          {
            where: {
              status: 'APPROVED',
              endedAt: { not: null },
              profile: { is: { id: 'p-1', accountType: 'BUSINESS' } },
            },
            data: { endedAt: null },
          },
        ]);
      });

      it('saves a creator category on a Creator, or one becoming a Creator, refuses it on another kind, and always lets it go', async () => {
        mockPrismaService.profile.update.mockResolvedValue(saved);
        mockPrismaService.profileMember.updateMany.mockResolvedValue({
          count: 0,
        });

        mockPrismaService.profile.findUnique.mockResolvedValue(
          stored('CREATOR'),
        );
        await editing.updateProfile('p-1', { creatorCategory: 'MUSICIAN' });
        expect(mockPrismaService.profile.update).toHaveBeenLastCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ creatorCategory: 'MUSICIAN' }),
          }),
        );

        mockPrismaService.profile.findUnique.mockResolvedValue(
          stored('PERSONAL'),
        );
        await editing.updateProfile('p-1', {
          accountType: 'CREATOR',
          creatorCategory: 'PHOTOGRAPHER',
        });
        expect(mockPrismaService.profile.update).toHaveBeenLastCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              accountType: 'CREATOR',
              creatorCategory: 'PHOTOGRAPHER',
            }),
          }),
        );

        mockPrismaService.profile.update.mockClear();
        mockPrismaService.profile.findUnique.mockResolvedValue(
          stored('BUSINESS'),
        );
        await expect(
          editing.updateProfile('p-1', { creatorCategory: 'ARTIST' }),
        ).rejects.toMatchObject({ status: 403 });
        expect(mockPrismaService.profile.update).not.toHaveBeenCalled();

        await editing.updateProfile('p-1', { creatorCategory: null });
        expect(mockPrismaService.profile.update).toHaveBeenLastCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ creatorCategory: null }),
          }),
        );
      });

      it('saves the address as a place of the map and links the Profile to it', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue(
          stored('BUSINESS'),
        );
        mockPrismaService.place.upsert.mockResolvedValue({
          id: 'place-1',
          name: place.name,
          fullName: place.fullName,
        });
        mockPrismaService.profile.update.mockResolvedValue(saved);

        await editing.updateProfile('p-1', {
          contactEmail: '  hola@shop.es ',
          businessPlace: place,
        });

        expect(mockPrismaService.place.upsert).toHaveBeenCalledWith(
          expect.objectContaining({ where: { mapboxId: 'mb-1' } }),
        );
        const { data } = mockPrismaService.profile.update.mock.lastCall[0];
        expect(data).toMatchObject({
          contactEmail: 'hola@shop.es',
          businessPlaceId: 'place-1',
        });
        expect(data).not.toHaveProperty('businessPlace');
      });

      it('leaves the address alone when the change does not name it', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue(
          stored('BUSINESS'),
        );
        mockPrismaService.place.upsert.mockClear();
        mockPrismaService.profile.update.mockResolvedValue(saved);

        await editing.updateProfile('p-1', { bio: 'New' });

        expect(mockPrismaService.place.upsert).not.toHaveBeenCalled();
        const { data } = mockPrismaService.profile.update.mock.lastCall[0];
        expect(data).not.toHaveProperty('businessPlaceId');
      });
    });

    it('should update accountType on Profile and not call user.update when isPrivate is undefined', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        username: 'testuser',
      });
      mockPrismaService.profile.update.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        username: 'testuser',
        accountType: 'CREATOR',
        verificationLevel: 'BASIC',
        privacyLevel: 'PUBLIC',
        user: {},
        _count: { followers: 0, following: 0 },
      });

      mockPrismaService.profileMember.updateMany.mockResolvedValue({
        count: 0,
      });

      const result = await editing.updateProfile('p-1', {
        accountType: 'CREATOR',
        bio: 'New bio',
      });

      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
      // A change of kind moves the team with it.
      expect(mockPrismaService.profileMember.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { profileId: 'p-1', status: 'ACTIVE' },
        }),
      );
      expect(mockPrismaService.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'p-1' },
          data: expect.objectContaining({
            accountType: 'CREATOR',
            bio: 'New bio',
          }),
        }),
      );
      expect(result.accountType).toBe('CREATOR');
    });

    it('does not enqueue a profile embedding when username/fullName/bio are all empty', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        username: 'testuser',
      });
      mockPrismaService.profile.update.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        username: '',
        fullName: null,
        bio: null,
        accountType: 'PERSONAL',
        verificationLevel: 'BASIC',
        privacyLevel: 'PUBLIC',
        user: {},
        _count: { followers: 0, following: 0 },
      });

      await editing.updateProfile('p-1', { bio: '' });

      expect(mockAiQueue.add).not.toHaveBeenCalled();
    });

    it('makes this Profile private without touching the person or their other Profiles', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        username: 'testuser',
        privacyLevel: 'PUBLIC',
      });
      mockPrismaService.profile.update.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        username: 'testuser',
        accountType: 'PERSONAL',
        verificationLevel: 'BASIC',
        privacyLevel: 'PRIVATE',
        user: {},
        _count: { followers: 0, following: 0 },
      });

      await editing.updateProfile('p-1', {
        isPrivate: true,
      });

      expect(mockPrismaService.profile.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: { privacyLevel: 'PRIVATE' },
      });
      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException if profile does not exist when updating', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue(null);
      await expect(editing.updateProfile('p-missing', {})).rejects.toThrow(
        AppException,
      );
    });

    it('should reset thumbnail/standard URLs when avatar is provided and enqueue embedding', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        username: 'avataruser',
      });
      mockPrismaService.profile.update.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        username: 'avataruser',
        fullName: 'Avatar User',
        bio: 'Bio text',
        accountType: 'PERSONAL',
        verificationLevel: 'BASIC',
        privacyLevel: 'PUBLIC',
        user: {},
        _count: { followers: 0, following: 0 },
      });

      await editing.updateProfile('p-1', {
        avatar: 'https://cdn.example.com/avatar.jpg',
        fullName: 'Avatar User',
      });

      expect(mockPrismaService.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            thumbnailUrl: null,
            standardUrl: null,
          }),
        }),
      );
      expect(mockAiQueue.add).toHaveBeenCalledWith(
        'generate-profile-embedding',
        expect.objectContaining({
          profileId: 'p-1',
          text: 'avataruser Avatar User Bio text',
        }),
      );

      // Verify catch handler when aiQueue.add rejects
      mockAiQueue.add.mockRejectedValueOnce(new Error('Queue failure'));
      await expect(
        editing.updateProfile('p-1', { bio: 'Another bio' }),
      ).resolves.toBeDefined();
    });

    it('creates a linked Media row for a new avatar and links avatarMediaId', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        username: 'avataruser',
      });
      mockPrismaService.media.create.mockResolvedValueOnce({
        id: 'avatar-media-1',
      });
      mockPrismaService.profile.update.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        username: 'avataruser',
        privacyLevel: 'PUBLIC',
        user: {},
        _count: { followers: 0, following: 0 },
      });

      await editing.updateProfile('p-1', {
        avatar: 'https://cdn.example.com/new-avatar.jpg',
      });

      expect(mockPrismaService.media.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          kind: 'IMAGE',
          status: 'READY',
          url: 'https://cdn.example.com/new-avatar.jpg',
        }),
      });
      expect(mockPrismaService.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            avatarMediaId: 'avatar-media-1',
          }),
        }),
      );
    });

    it('does not create a Media row when avatar is not part of the update', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        username: 'nochange',
      });
      mockPrismaService.profile.update.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        username: 'nochange',
        privacyLevel: 'PUBLIC',
        user: {},
        _count: { followers: 0, following: 0 },
      });

      await editing.updateProfile('p-1', { bio: 'just a bio change' });

      expect(mockPrismaService.media.create).not.toHaveBeenCalled();
    });

    it('clears avatarMediaId (not just avatar) when the avatar is explicitly cleared', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        username: 'clearer',
      });
      mockPrismaService.profile.update.mockResolvedValue({
        id: 'p-1',
        userId: 'u-1',
        username: 'clearer',
        avatar: null,
        privacyLevel: 'PUBLIC',
        user: {},
        _count: { followers: 0, following: 0 },
      });

      await editing.updateProfile('p-1', { avatar: null as unknown as string });

      expect(mockPrismaService.media.create).not.toHaveBeenCalled();
      expect(mockPrismaService.profile.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            avatar: null,
            avatarMediaId: null,
          }),
        }),
      );
    });
  });

  describe('getProfile DB fallback and verification', () => {
    it('loads profile from DB when not in cache and calculates verification and standing', async () => {
      mockCacheManager.get.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'p-db',
        userId: 'u-db',
        username: 'dbuser',
        verificationLevel: 'BASIC',
        accountType: 'PERSONAL',
        suspendedUntil: null,
        user: {
          id: 'u-db',
          createdAt: new Date('2026-01-01'),
          lastSeenAt: new Date(),
          isActive: true,
          strikeCount: 0,
          emailVerified: new Date(),
          identityVerifiedAt: new Date(),
          signupCountry: 'ES',
          botLabeledAt: null,
          settings: { privacyLevel: 'PUBLIC' },
        },
        _count: { posts: 5, followers: 10, following: 2 },
      });
      mockPrismaService.platformSubscription = {
        findMany: vi
          .fn()
          .mockResolvedValue([{ plan: { features: ['verified_badge'] } }]),
      };

      const res: any = await profiles.getProfile('dbuser');
      expect(res.username).toBe('dbuser');
      expect(res.isVerified).toBe(true);
      expect(res.identityVerified).toBe(true);
      expect(mockCacheManager.set).toHaveBeenCalledWith(
        'profile:dbuser',
        expect.any(Object),
        600000,
      );
    });

    it.each([
      ['Plus', 'VERIFIED', ['verified_badge', 'profile_colour'], 'teal'],
      ['Creator', 'ELITE', ['verified_badge', 'profile_colour'], 'teal'],
      ['Business', 'BUSINESS', ['verified_badge', 'profile_colour'], 'teal'],
      ['Verified', 'VERIFIED', ['verified_badge'], null],
      ['no', 'BASIC', [], null],
    ])(
      'a Profile on the %s plan shows the colour it chose only when its plan includes it',
      async (_plan, level, features, shown) => {
        mockCacheManager.get.mockResolvedValue(null);
        mockPrismaService.profile.findFirst.mockResolvedValue({
          id: 'p-colour',
          userId: 'u-colour',
          username: 'colouruser',
          verificationLevel: level,
          accountType: 'CREATOR',
          // The choice stays stored when the plan that includes it ends.
          accentColor: 'teal',
          user: null,
          _count: { posts: 0, followers: 0, following: 0 },
        });
        mockPrismaService.platformSubscription = {
          findMany: vi
            .fn()
            .mockResolvedValue(
              features.length > 0 ? [{ plan: { features } }] : [],
            ),
        };

        const res: any = await profiles.getProfile('colouruser');
        expect(res.accentColor).toBe(shown);
      },
    );

    it('shows the verified company mark only on the Business plan with an approved verification, hidden while other details wait', async () => {
      mockCacheManager.get.mockResolvedValue(null);
      const company = (over = {}) => ({
        id: 'p-company',
        userId: 'u-company',
        username: 'companyuser',
        verificationLevel: 'BUSINESS',
        accountType: 'BUSINESS',
        user: null,
        _count: { posts: 0, followers: 0, following: 0 },
        ...over,
      });
      const acme = {
        legalName: 'Acme SL',
        taxId: 'B12345674',
        domain: 'acme.es',
      };
      mockPrismaService.platformSubscription = {
        findMany: vi.fn().mockResolvedValue([]),
      };
      // The approved verification, then the application waiting, if any.
      const holds = (approved: object | null, pending: object | null) => {
        mockPrismaService.companyVerification = {
          findFirst: vi.fn(({ where }: { where: { status: string } }) =>
            Promise.resolve(where.status === 'APPROVED' ? approved : pending),
          ),
        };
      };
      mockPrismaService.profile.findFirst.mockResolvedValue(company());
      const mark = async () =>
        ((await profiles.getProfile('companyuser')) as any).verifiedCompany;

      holds(acme, null);
      expect(await mark()).toBe(true);
      // Both applications are read with every detail that tells one company
      // from another; one left out would never differ.
      const { findFirst } = mockPrismaService.companyVerification;
      expect(findFirst).toHaveBeenCalledTimes(2);
      for (const [query] of findFirst.mock.calls) {
        expect(query.select).toEqual(
          expect.objectContaining({
            legalName: true,
            country: true,
            taxId: true,
            registrationNumber: true,
            domain: true,
          }),
        );
      }
      // The same details again under review: it stays.
      holds(acme, { ...acme });
      expect(await mark()).toBe(true);
      // Another legal name, tax ID or domain under review: hidden until
      // decided, back if that one is rejected or withdrawn.
      holds(acme, { ...acme, domain: 'acme.com' });
      expect(await mark()).toBe(false);
      holds(acme, { ...acme, legalName: 'Acme Spain SL' });
      expect(await mark()).toBe(false);
      // So does another country, or another registration number outside
      // the EU; an approval from before the country was asked is Spanish.
      holds(
        { ...acme, country: 'US', taxId: null, registrationNumber: '1' },
        { ...acme, country: 'US', taxId: null, registrationNumber: '2' },
      );
      expect(await mark()).toBe(false);
      holds({ ...acme, country: 'ES' }, { ...acme, country: 'PT' });
      expect(await mark()).toBe(false);
      holds({ ...acme, country: null }, { ...acme, country: 'ES' });
      expect(await mark()).toBe(true);
      // Stored encrypted, each time differently: the same number is the
      // same company, another one is not, and one stored before numbers
      // were encrypted is compared as it is.
      const sole = {
        legalName: 'Anna Svensson',
        country: 'SE',
        taxId: '750102001801',
        registrationNumber: null,
        domain: null,
      };
      holds(sealNumbers(crypto, sole), sealNumbers(crypto, sole));
      expect(await mark()).toBe(true);
      holds(sole, sealNumbers(crypto, sole));
      expect(await mark()).toBe(true);
      holds(
        sealNumbers(crypto, sole),
        sealNumbers(crypto, { ...sole, taxId: '750102001901' }),
      );
      expect(await mark()).toBe(false);
      // Only whether the mark shows leaves: never a number, in the clear or
      // sealed.
      holds(sealNumbers(crypto, sole), null);
      const shown = JSON.stringify(await profiles.getProfile('companyuser'));
      expect(shown).toContain('"verifiedCompany":true');
      expect(shown).not.toMatch(/750102001801|taxId|registrationNumber/);
      holds(null, null);
      expect(await mark()).toBe(false);

      // A profile served from the cache reads the mark fresh.
      mockCacheManager.get.mockResolvedValueOnce({
        id: 'p-company',
        username: 'companyuser',
        accountType: 'BUSINESS',
        verificationLevel: 'BUSINESS',
        verifiedCompany: false,
      });
      holds(acme, null);
      expect(await mark()).toBe(true);

      // Without the plan the mark is hidden; nothing is read.
      holds(acme, null);
      mockPrismaService.profile.findFirst.mockResolvedValue(
        company({ verificationLevel: 'ELITE' }),
      );
      expect(await mark()).toBe(false);
      expect(
        mockPrismaService.companyVerification.findFirst,
      ).not.toHaveBeenCalled();
    });

    it('handles ELITE verificationLevel without platformSubscription', async () => {
      mockCacheManager.get.mockResolvedValue(null);
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'p-elite',
        userId: 'u-elite',
        username: 'eliteuser',
        verificationLevel: 'ELITE',
        accountType: 'CREATOR',
        user: null,
        _count: { posts: 0, followers: 0, following: 0 },
      });
      mockPrismaService.platformSubscription = {
        findMany: vi.fn().mockResolvedValue([]),
      };

      const res: any = await profiles.getProfile('eliteuser');
      expect(res.isVerified).toBe(true);
      expect(res.user).toBeUndefined();
    });
  });

  describe('searchProfiles', () => {
    it('returns empty array when query is empty', async () => {
      const res = await profiles.searchProfiles('', 'viewer-1');
      expect(res).toEqual([]);
    });

    it('searches profiles by username or fullName', async () => {
      mockPrismaService.profile.findMany = vi
        .fn()
        .mockResolvedValue([
          { id: 'p-1', username: 'alice', fullName: 'Alice Wonderland' },
        ]);

      const res = await profiles.searchProfiles('alice', 'viewer-1');
      expect(res).toHaveLength(1);
      expect(mockPrismaService.profile.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          take: 10,
        }),
      );
    });

    it('never returns deactivated accounts', async () => {
      mockPrismaService.profile.findMany = vi.fn().mockResolvedValue([]);

      await profiles.searchProfiles('alice', 'viewer-1');

      const { where } = mockPrismaService.profile.findMany.mock.calls[0][0];
      expect(where.user).toEqual({ deactivatedAt: null, isActive: true });
    });

    it('hides Profiles in a block relation with the viewer, in both directions', async () => {
      mockPrismaService.profile.findMany = vi.fn().mockResolvedValue([]);

      await profiles.searchProfiles('alice', 'viewer-1');

      const { where } = mockPrismaService.profile.findMany.mock.calls[0][0];
      expect(where.user).toEqual({ deactivatedAt: null, isActive: true });
      expect(where.AND[0]).toEqual({
        user: { isTestAccount: false },
        blocking: { none: { blockedId: 'viewer-1' } },
        blockedBy: { none: { blockerId: 'viewer-1' } },
      });
    });

    it('never returns banned or suspended Profiles, as the people search', async () => {
      mockPrismaService.profile.findMany = vi.fn().mockResolvedValue([]);

      await profiles.searchProfiles('alice', 'viewer-1');

      const { where } = mockPrismaService.profile.findMany.mock.calls[0][0];
      expect(where.isAccountBanned).toBe(false);
      expect(where.AND[1]).toEqual({
        OR: [
          { suspendedUntil: null },
          { suspendedUntil: { lt: expect.any(Date) } },
        ],
      });
    });
  });

  describe('getMyProfile', () => {
    it('throws NotFound if profile not found', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue(null);
      await expect(own.getMyProfile('p-missing')).rejects.toThrow(AppException);
    });

    it('returns own profile with subscription check and flattened settings', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-me',
        userId: 'u-me',
        username: 'myuser',
        privacyLevel: 'PRIVATE',
        verificationLevel: 'BUSINESS',
        accountType: 'BUSINESS',
        suspendedUntil: null,
        user: {
          id: 'u-me',
          email: 'me@example.com',
          role: 'USER',
          createdAt: new Date(),
          lastSeenAt: new Date(),
          isActive: true,
          strikeCount: 0,
          identityVerifiedAt: null,
          signupCountry: 'US',
          botLabeledAt: null,
          settings: { isOnboarded: true },
        },
        _count: { followers: 100, following: 50 },
      });
      mockPrismaService.platformSubscription = {
        findMany: vi.fn().mockResolvedValue([]),
      };
      mockPrismaService.signIn = {
        findFirst: vi.fn().mockResolvedValue({
          email: 'me@example.com',
          emailVerified: new Date(),
        }),
      };

      const res = await own.getMyProfile('p-me');
      expect(res.username).toBe('myuser');
      expect(res.isPrivate).toBe(true);
      expect(res.isVerified).toBe(true);
      expect(res).not.toHaveProperty('companyVerified');
      // The badge is looked for among the plans of this Profile, not among
      // those of the person's other Profiles.
      expect(
        mockPrismaService.platformSubscription.findMany.mock.calls[0][0].where,
      ).toMatchObject({ profileId: 'p-me' });
      expect(
        mockPrismaService.platformSubscription.findMany.mock.calls[0][0].where,
      ).not.toHaveProperty('userId');
      // A session that names no sign-in reads the Profile's own sign-in.
      expect(mockPrismaService.signIn.findFirst).toHaveBeenCalledWith({
        where: { profiles: { some: { id: 'p-me' } } },
        select: { email: true, emailVerified: true, isTwoFactorEnabled: true },
      });
      expect(res.user?.email).toBe('me@example.com');
      expect(res.user?.isTwoFactorEnabled).toBe(false);
      expect(res.emailConfirmed).toBe(true);
    });

    it('shows the email of the sign-in of the session, and whether that one is verified', async () => {
      mockPrismaService.profile.findUnique.mockResolvedValue({
        id: 'p-shop',
        userId: 'u-me',
        username: 'myshop',
        verificationLevel: 'BASIC',
        suspendedUntil: null,
        user: {
          id: 'u-me',
          email: 'me@example.com',
          emailVerified: new Date(),
          isActive: true,
          settings: { isOnboarded: true, privacyLevel: 'PUBLIC' },
        },
        _count: { followers: 0, following: 0, strikes: 0 },
      });
      mockPrismaService.platformSubscription = {
        findMany: vi.fn().mockResolvedValue([]),
      };
      mockPrismaService.signIn = {
        findFirst: vi.fn().mockResolvedValue({
          email: 'shop@example.com',
          emailVerified: null,
          isTwoFactorEnabled: true,
        }),
      };

      const res = await own.getMyProfile('p-shop', 'sign-in-own');

      // Looked for inside the account of the Profile.
      expect(mockPrismaService.signIn.findFirst).toHaveBeenCalledWith({
        where: { id: 'sign-in-own', userId: 'u-me' },
        select: { email: true, emailVerified: true, isTwoFactorEnabled: true },
      });
      expect(res.user?.email).toBe('shop@example.com');
      expect(res.emailConfirmed).toBe(false);
      expect(res.emailVerified).toBeNull();
      // Its second step too, for the settings switch.
      expect(res.user?.isTwoFactorEnabled).toBe(true);
    });

    // The column keeps the notice whole; app bundles from before revisions
    // compare legalNoticeSeenVersion with LEGAL_TEXTS_VERSION, so it carries
    // the version alone, and legalNoticeSeen the whole recorded value.
    it.each([
      ['2026-12-27#2', '2026-12-27', '2026-12-27#2'],
      ['2026-12-05', '2026-12-05', '2026-12-05'],
      [null, null, null],
    ])(
      'says the notice recorded as %s as version %s and seen %s',
      async (recorded, version, seen) => {
        mockPrismaService.profile.findUnique.mockResolvedValue({
          id: 'p-me',
          userId: 'u-me',
          username: 'myuser',
          verificationLevel: 'BASIC',
          suspendedUntil: null,
          user: {
            id: 'u-me',
            email: 'me@example.com',
            isActive: true,
            legalNoticeSeenVersion: recorded,
            settings: { isOnboarded: true },
          },
          _count: { followers: 0, following: 0, strikes: 0 },
        });
        mockPrismaService.platformSubscription = {
          findMany: vi.fn().mockResolvedValue([]),
        };
        mockPrismaService.signIn = {
          findFirst: vi.fn().mockResolvedValue({
            email: 'me@example.com',
            emailVerified: new Date(),
          }),
        };

        const res = await own.getMyProfile('p-me');

        expect(res.user?.legalNoticeSeenVersion).toBe(version);
        expect(res.user?.legalNoticeSeen).toBe(seen);
      },
    );
  });

  describe('deactivateAccount & deleteAccount', () => {
    it('deactivates account and drops the cached view of each of its Profiles', async () => {
      mockPrismaService.profile.findMany.mockResolvedValue([
        { username: 'deactivateuser' },
        { username: 'Second.Profile' },
      ]);
      mockPrismaService.user.update.mockResolvedValue({
        id: 'u-1',
        isActive: false,
      });

      const res = await own.deactivateAccount('u-1', 'p-1');
      expect(res.isActive).toBe(false);
      // Regression: the profile id used to be passed where a user id belongs.
      expect(mockPrismaService.user.update).toHaveBeenCalledWith({
        where: { id: 'u-1' },
        data: { isActive: false, deactivatedAt: expect.any(Date) },
      });
      expect(mockPrismaService.profile.findMany).toHaveBeenCalledWith({
        where: { userId: 'u-1' },
        select: { username: true },
      });
      expect(mockCacheManager.del).toHaveBeenCalledWith(
        'profile:deactivateuser',
      );
      expect(mockCacheManager.del).toHaveBeenCalledWith(
        'profile:second.profile',
      );
    });

    // AccountErasureService.scheduleDeletion drops the cached view of every Profile.
    it('schedules account deletion through AccountErasureService', async () => {
      const scheduledDate = new Date('2026-10-15T00:00:00.000Z');
      mockAccountErasure.scheduleDeletion.mockResolvedValue(scheduledDate);

      const res = await own.deleteAccount('u-del', 'p-del');
      expect(res.success).toBe(true);
      expect(mockAccountErasure.scheduleDeletion).toHaveBeenCalledWith('u-del');
      expect(res.scheduled_deletion_at).toBe(scheduledDate.toISOString());
    });
  });

  describe('multi-profile (One Identity, Multiple Profiles)', () => {
    describe('getMyProfiles', () => {
      it('returns all profiles for a user and calculates isSuspended correctly', async () => {
        const futureDate = new Date(Date.now() + 100000);
        mockPrismaService.profile.findMany.mockResolvedValue([
          {
            id: 'p-1',
            username: 'persona_one',
            fullName: 'Persona One',
            suspendedUntil: null,
            _count: { posts: 5, followers: 10, following: 2 },
          },
          {
            id: 'p-2',
            username: 'persona_two',
            fullName: 'Persona Two',
            suspendedUntil: futureDate,
            _count: { posts: 0, followers: 0, following: 0 },
          },
        ]);

        const profiles = await own.getMyProfiles('u-1');

        expect(mockPrismaService.profile.findMany).toHaveBeenCalledWith({
          where: { userId: 'u-1' },
          orderBy: { createdAt: 'asc' },
          select: expect.any(Object),
        });
        expect(profiles).toHaveLength(2);
        expect(profiles[0].isSuspended).toBe(false);
        expect(profiles[1].isSuspended).toBe(true);
      });
    });

    describe('createProfile', () => {
      it("makes the photo the new Profile's own, in the same transaction", async () => {
        mockPrismaService.profile.findMany.mockResolvedValueOnce([
          { id: 'p-a' },
        ]);
        mockPrismaService.profile.count.mockResolvedValue(1);
        mockPrismaService.profile.findFirst.mockResolvedValue(null);
        mockPrismaService.profile.create.mockResolvedValue({
          id: 'p-new',
          userId: 'u-1',
          username: 'new_one',
        });

        await editing.createProfile('u-1', {
          username: 'new_one',
          avatar: '/uploads/face.jpg',
        } as never);

        expect(mockPrismaService.storedFile.updateMany).toHaveBeenCalledWith({
          where: { key: '/uploads/face.jpg', profileId: { not: null } },
          data: { profileId: 'p-new' },
        });
      });

      it("takes as a new Profile's photo a file of any of the person's Profiles, and no other", async () => {
        mockPrismaService.profile.findMany.mockResolvedValueOnce([
          { id: 'p-a' },
          { id: 'p-b' },
        ]);
        mockStoredFiles.assertOwnedBy.mockRejectedValueOnce(
          new Error('FILE_NOT_OWNED'),
        );

        await expect(
          editing.createProfile('u-1', {
            username: 'new_one',
            avatar: '/uploads/face.jpg',
          } as never),
        ).rejects.toThrow('FILE_NOT_OWNED');
        expect(mockStoredFiles.assertOwnedBy).toHaveBeenCalledWith(
          ['p-a', 'p-b'],
          ['/uploads/face.jpg'],
        );
        expect(mockPrismaService.profile.create).not.toHaveBeenCalled();
      });

      it('creates an additional profile under the user and enqueues embedding', async () => {
        mockPrismaService.profile.count.mockResolvedValue(1);
        mockPrismaService.profile.findFirst.mockResolvedValue(null); // username available
        mockPrismaService.profile.create.mockResolvedValue({
          id: 'p-new',
          userId: 'u-1',
          username: 'persona_creative',
          fullName: 'Creative Persona',
          bio: 'Artist and designer',
        });

        const res = await editing.createProfile('u-1', {
          username: 'persona_creative',
          fullName: 'Creative Persona',
          bio: 'Artist and designer',
          accountType: 'CREATOR',
        });

        expect(mockPrismaService.profile.count).toHaveBeenCalledWith({
          where: { userId: 'u-1' },
        });
        expect(mockPrismaService.profile.create).toHaveBeenCalledWith({
          data: {
            userId: 'u-1',
            username: 'persona_creative',
            fullName: 'Creative Persona',
            bio: 'Artist and designer',
            avatar: null,
            website: null,
            location: null,
            accountType: 'CREATOR',
          },
        });
        expect(mockAiQueue.add).toHaveBeenCalledWith(
          'generate-profile-embedding',
          {
            profileId: 'p-new',
            text: 'persona_creative Creative Persona Artist and designer',
          },
        );
        expect(res.id).toBe('p-new');
      });

      it('creates a BUSINESS profile under the user identity with business accountType', async () => {
        mockPrismaService.profile.count.mockResolvedValue(2);
        mockPrismaService.profile.findFirst.mockResolvedValue(null);
        mockPrismaService.profile.create.mockResolvedValue({
          id: 'p-biz',
          userId: 'u-1',
          username: 'acme_corp',
          fullName: 'Acme Corporation',
          bio: 'Official brand presence',
          accountType: 'BUSINESS',
        });

        const res = await editing.createProfile('u-1', {
          username: 'acme_corp',
          fullName: 'Acme Corporation',
          bio: 'Official brand presence',
          accountType: 'BUSINESS',
        });

        expect(mockPrismaService.profile.create).toHaveBeenCalledWith({
          data: {
            userId: 'u-1',
            username: 'acme_corp',
            fullName: 'Acme Corporation',
            bio: 'Official brand presence',
            avatar: null,
            website: null,
            location: null,
            accountType: 'BUSINESS',
          },
        });
        expect(res.accountType).toBe('BUSINESS');
      });

      it('lets an identity with a Profile on the Business plan have up to 10', async () => {
        mockPrismaService.profile.count.mockResolvedValue(5);
        mockPrismaService.profile.findFirst.mockResolvedValueOnce({
          id: 'p-business',
        });
        mockPrismaService.profile.findUnique.mockResolvedValue(null);
        mockPrismaService.profile.create.mockResolvedValue({
          id: 'p-6',
          username: 'profile_six',
        });

        await editing.createProfile('u-1', { username: 'profile_six' });

        expect(mockPrismaService.profile.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { userId: 'u-1', verificationLevel: 'BUSINESS' },
          }),
        );
        expect(mockPrismaService.profile.create).toHaveBeenCalled();
      });

      it('stops an identity on the Business plan at 10 profiles', async () => {
        mockPrismaService.profile.count.mockResolvedValue(10);
        mockPrismaService.profile.findFirst.mockResolvedValueOnce({
          id: 'p-business',
        });
        mockPrismaService.profile.create.mockClear();

        await expect(
          editing.createProfile('u-1', { username: 'profile_eleven' }),
        ).rejects.toThrow(
          expect.objectContaining({
            message: expect.stringContaining('Maximum limit of 10 profiles'),
          }),
        );
        expect(mockPrismaService.profile.create).not.toHaveBeenCalled();
      });

      it('rejects creation when user has already reached 5 profiles', async () => {
        mockPrismaService.profile.count.mockResolvedValue(5);
        mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);
        mockPrismaService.profile.create.mockClear();

        await expect(
          editing.createProfile('u-1', { username: 'profile_six' }),
        ).rejects.toThrow(
          expect.objectContaining({
            message: expect.stringContaining('Maximum limit of 5 profiles'),
          }),
        );
        expect(mockPrismaService.profile.create).not.toHaveBeenCalled();
      });

      it('rejects creation when username is already taken', async () => {
        mockPrismaService.profile.count.mockResolvedValue(2);
        mockPrismaService.profile.findFirst.mockResolvedValue({
          id: 'existing-id',
        });

        await expect(
          editing.createProfile('u-1', { username: 'taken_user' }),
        ).rejects.toMatchObject({
          status: 400,
          errorCode: 'USERNAME_TAKEN',
          message: 'This username is already taken',
        });
        expect(mockPrismaService.profile.create).not.toHaveBeenCalled();
      });

      // A Profile's page is circlesfera.com/<username>: a new Profile may not
      // take the name of an address of the site.
      it.each([
        ['explore', 'USERNAME_RESERVED', 'This username is reserved'],
        ['Pricing', 'USERNAME_RESERVED', 'This username is reserved'],
        ['robots.txt', 'USERNAME_RESERVED', 'This username is reserved'],
        ['an..a', 'INVALID_INPUT', NEW_USERNAME_RULE_MESSAGE],
      ])(
        'creates no Profile named %s, which nobody may take',
        async (username, errorCode, message) => {
          mockPrismaService.profile.count.mockResolvedValue(2);
          mockPrismaService.profile.create.mockClear();

          await expect(
            editing.createProfile('u-1', { username }),
          ).rejects.toMatchObject({ status: 400, errorCode, message });
          expect(mockPrismaService.profile.create).not.toHaveBeenCalled();
        },
      );

      it('checks the name again under its lock and creates nothing when Ana was taken meanwhile', async () => {
        mockPrismaService.profile.count.mockResolvedValue(1);
        // Free when first asked; taken by a sign-up or a rename that
        // committed while this one waited for the lock.
        mockPrismaService.profile.findFirst
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 'p-other' });

        try {
          await expect(
            editing.createProfile('u-1', { username: 'Ana' }),
          ).rejects.toMatchObject({
            message: 'This username is already taken',
          });
          expect(mockPrismaService.$executeRaw).toHaveBeenCalledTimes(1);
          expect(
            mockPrismaService.$executeRaw.mock.calls[0][0].join('?'),
          ).toContain('pg_advisory_xact_lock');
          // Under the lock, any Profile with the name in any case counts.
          expect(mockPrismaService.profile.findFirst).toHaveBeenLastCalledWith({
            where: { username: { in: ['Ana'], mode: 'insensitive' } },
            select: { id: true },
          });
          expect(mockPrismaService.profile.create).not.toHaveBeenCalled();
        } finally {
          mockPrismaService.profile.findFirst.mockReset();
        }
      });

      // A writer that skipped the lock took ana after the check: the unique
      // index on lower(username) refuses the row, and the answer is the one
      // the check gives, never a server error.
      it('answers a new Profile the index refuses as the name being taken', async () => {
        mockPrismaService.profile.count.mockResolvedValue(1);
        mockPrismaService.profile.findFirst.mockResolvedValue(null);
        mockPrismaService.profile.create.mockRejectedValueOnce(
          uniqueViolation('profiles_username_lower_key'),
        );

        try {
          await expect(
            editing.createProfile('u-1', { username: 'Ana' }),
          ).rejects.toMatchObject({
            errorCode: 'USERNAME_TAKEN',
            message: 'This username is already taken',
          });
          expect(mockAiQueue.add).not.toHaveBeenCalled();
        } finally {
          mockPrismaService.profile.findFirst.mockReset();
        }
      });

      it('rejects creation when username format is invalid', async () => {
        mockPrismaService.profile.count.mockResolvedValue(1);

        await expect(
          editing.createProfile('u-1', {
            username: 'invalid name with spaces',
          }),
        ).rejects.toThrow();
        expect(mockPrismaService.profile.create).not.toHaveBeenCalled();
      });
    });

    describe('switchProfile', () => {
      it('allows switching to a valid profile owned by the user', async () => {
        const targetProfile = {
          id: 'p-2',
          userId: 'u-1',
          username: 'persona_two',
          isAccountBanned: false,
          suspendedUntil: null,
        };
        mockPrismaService.profile.findUnique.mockResolvedValue(targetProfile);

        const res = await own.switchProfile('u-1', 'p-2');

        expect(mockPrismaService.profile.findUnique).toHaveBeenCalledWith({
          where: { id: 'p-2' },
        });
        expect(res).toEqual(targetProfile);
      });

      it('switches into a Profile the person works on as an active team member, and not otherwise', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue({
          id: 'p-shop',
          userId: 'u-owner',
          username: 'shop',
          isAccountBanned: false,
          suspendedUntil: null,
        });
        mockPrismaService.profileMember.findUnique.mockResolvedValueOnce({
          status: 'ACTIVE',
        });
        await expect(own.switchProfile('u-1', 'p-shop')).resolves.toMatchObject(
          { id: 'p-shop' },
        );
        expect(mockPrismaService.profileMember.findUnique).toHaveBeenCalledWith(
          {
            where: { profileId_userId: { profileId: 'p-shop', userId: 'u-1' } },
            select: { status: true },
          },
        );

        for (const status of ['INVITED', 'PAUSED', 'REMOVED']) {
          mockPrismaService.profileMember.findUnique.mockResolvedValueOnce({
            status,
          });
          await expect(own.switchProfile('u-1', 'p-shop')).rejects.toThrow(
            expect.objectContaining({
              message: expect.stringContaining('does not belong'),
            }),
          );
        }
      });

      it('shows a team member the Profile as anyone sees it, with their role and nothing of the account', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue({
          username: 'shop',
        });
        const spy = vi
          .spyOn(profiles, 'getProfile')
          .mockResolvedValue({ id: 'p-shop', username: 'shop' } as never);

        const view = await profiles.getMemberProfile('p-shop', 'EDITOR');

        expect(spy).toHaveBeenCalledWith('shop', 'p-shop');
        expect(view).toEqual({
          id: 'p-shop',
          username: 'shop',
          memberRole: 'EDITOR',
          // The Profile's plan, not the member's, decides the colour.
          canChooseColour: false,
        });
        spy.mockRestore();
      });

      it('shows a team member a Profile of a test account they work on', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValueOnce({
          username: 'qa_shop',
        });
        mockCacheManager.get.mockResolvedValueOnce({
          id: 'p-qa',
          username: 'qa_shop',
        });
        // The Profile's account is a test account: a reader from the real
        // audience would not find it.
        mockPrismaService.user.findMany.mockResolvedValue([
          { isTestAccount: true, profiles: [{ id: 'p-qa' }] },
        ]);

        try {
          const view = await profiles.getMemberProfile('p-qa', 'EDITOR');

          expect(view).toMatchObject({
            id: 'p-qa',
            username: 'qa_shop',
            memberRole: 'EDITOR',
          });
        } finally {
          mockPrismaService.user.findMany.mockResolvedValue([]);
        }
      });

      it('a team Profile that is gone is not found', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue(null);
        await expect(
          profiles.getMemberProfile('p-gone', 'EDITOR'),
        ).rejects.toMatchObject({ errorCode: 'PROFILE_NOT_FOUND' });
      });

      it('rejects switching if profile belongs to a different user', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue({
          id: 'p-other',
          userId: 'u-stranger',
          username: 'stranger',
          isAccountBanned: false,
        });

        await expect(own.switchProfile('u-1', 'p-other')).rejects.toThrow(
          expect.objectContaining({
            message: expect.stringContaining(
              'Profile not found or does not belong to this account',
            ),
          }),
        );
      });

      it('rejects switching if target profile is account banned', async () => {
        mockPrismaService.profile.findUnique.mockResolvedValue({
          id: 'p-banned',
          userId: 'u-1',
          username: 'banned_persona',
          isAccountBanned: true,
          accountBanReason: 'Severe terms violation',
        });

        await expect(own.switchProfile('u-1', 'p-banned')).rejects.toThrow(
          expect.objectContaining({
            message: expect.stringContaining('Target profile is banned'),
          }),
        );
      });

      it('rejects switching if target profile is suspended', async () => {
        const futureDate = new Date(Date.now() + 3600000);
        mockPrismaService.profile.findUnique.mockResolvedValue({
          id: 'p-suspended',
          userId: 'u-1',
          username: 'suspended_persona',
          isAccountBanned: false,
          suspendedUntil: futureDate,
        });

        await expect(own.switchProfile('u-1', 'p-suspended')).rejects.toThrow(
          expect.objectContaining({
            message: expect.stringContaining('Target profile is suspended'),
          }),
        );
      });
    });
  });
});
