import { LEGAL_NOTICE_SEEN, LEGAL_NOTICES } from '@circlesfera/shared';
import { getQueueToken } from '@nestjs/bullmq';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  AccountType,
  ContentRating,
  SubscriptionStatus,
  VerificationLevel,
  Visibility,
} from '@prisma/client';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { CryptoService } from '../common/services/crypto.service.js';
import { AccountEmailsService } from '../email/account-emails.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SITEMAP_GENERATION_KEY } from '../seo/sitemap-cache.js';
import { StripeService } from '../stripe/stripe.service.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { AccountDataService } from './account-data.service.js';
import { AccountErasureService } from './account-erasure.service.js';
import {
  ContentPreferenceDto,
  VisibilityDto,
} from './dto/update-settings.dto.js';
import { IdentityVerificationService } from './identity-verification.service.js';
import { legalNoticeSeenFields } from './legal-notice-seen.js';
import { UserSettingsService } from './user-settings.service.js';
import { UsersService } from './users.service.js';

const mockUploadsService = {
  scheduleMediaDeletion: vi.fn().mockResolvedValue(undefined),
};

describe('UsersService', () => {
  const mockCacheManager = { del: vi.fn() };
  const mockEmailService = {
    underMinimumAgeMail: vi.fn().mockResolvedValue({
      to: 'child@example.com',
      subject: 'Deactivated',
      html: '<p>x</p>',
    }),
  };
  let service: UsersService;
  let accountData: AccountDataService;
  let accountErasure: AccountErasureService;
  let userSettings: UserSettingsService;
  let identity: IdentityVerificationService;

  // What else the export reads about the person, empty unless a test fills it.
  const heldModels = {
    profileStrike: { findMany: vi.fn() },
    riskCase: { findMany: vi.fn() },
    searchHistory: { findMany: vi.fn() },
    interactionEvent: { findMany: vi.fn() },
    postView: { findMany: vi.fn() },
    storyView: { findMany: vi.fn() },
    supportTicket: { findMany: vi.fn() },
    platformSubscription: { findMany: vi.fn() },
    userExperiment: { findMany: vi.fn() },
    companyVerification: {
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    staffNote: { findMany: vi.fn() },
    pushSubscription: { findMany: vi.fn() },
    nativePushToken: { findMany: vi.fn() },
    adConsent: { findMany: vi.fn() },
    adContextObjection: { findUnique: vi.fn() },
    adConsentProof: { createMany: vi.fn() },
    adCampaign: { findMany: vi.fn() },
    hiddenAdvertiser: { findMany: vi.fn().mockResolvedValue([]) },
    adAccessWithdrawal: { findMany: vi.fn().mockResolvedValue([]) },
    adImpression: { findMany: vi.fn().mockResolvedValue([]) },
    adRetention: { findUnique: vi.fn().mockResolvedValue(null) },
    promotionView: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const mockCrypto = {
    decrypt: vi.fn((text: string) => text.replace(/^cipher_/, '')),
    fingerprint: vi.fn((purpose: string, text: string) => `${purpose}:${text}`),
  };

  // What the person paid for.
  const paymentModels = {
    promotion: { findMany: vi.fn().mockResolvedValue([]) },
    adCampaignPayment: {
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    paymentDispute: { findMany: vi.fn().mockResolvedValue([]) },
  };

  const mockPrismaService = {
    ...heldModels,
    ...paymentModels,
    $transaction: vi
      .fn()
      .mockImplementation((cb: any) => cb(mockPrismaService)),
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
      updateMany: vi.fn(),
    },
    adminAuditLog: { create: vi.fn() },
    signIn: { findMany: vi.fn().mockResolvedValue([]) },
    secondStepReset: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    profileMember: { updateMany: vi.fn() },
    profile: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
    userSettings: {
      findUnique: vi.fn(),
      create: vi.fn(),
      upsert: vi.fn(),
    },
    refreshToken: {
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    $queryRaw: vi.fn().mockResolvedValue([]),
    follow: {
      findMany: vi.fn(),
    },
    block: {
      findMany: vi.fn(),
    },
  };

  const mockStripeService = {
    createIdentityVerificationSession: vi.fn(),
    getIdentityVerificationSession: vi.fn(),
  };

  const mockUsersQueue = {
    add: vi.fn(),
    getJob: vi.fn(),
  };

  const mockOutboxService = {
    enqueue: vi.fn().mockResolvedValue({ id: 'outbox-1' }),
    triggerImmediatePublish: vi.fn(),
  };

  const mockEventEmitter = {
    emit: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockPrismaService.$transaction.mockImplementation((cb: any) =>
      cb(mockPrismaService),
    );
    for (const model of Object.values(heldModels)) {
      if ('findMany' in model) model.findMany.mockResolvedValue([]);
    }

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        AccountDataService,
        AccountErasureService,
        UserSettingsService,
        IdentityVerificationService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: StripeService, useValue: mockStripeService },
        { provide: OutboxService, useValue: mockOutboxService },
        { provide: EventEmitter2, useValue: mockEventEmitter },
        { provide: CACHE_MANAGER, useValue: mockCacheManager },
        { provide: CryptoService, useValue: mockCrypto },
        { provide: AccountEmailsService, useValue: mockEmailService },
        { provide: UploadsService, useValue: mockUploadsService },
        {
          provide: getQueueToken('users-processing'),
          useValue: mockUsersQueue,
        },
      ],
    }).compile();

    service = module.get<UsersService>(UsersService);
    accountData = module.get(AccountDataService);
    accountErasure = module.get(AccountErasureService);
    userSettings = module.get(UserSettingsService);
    identity = module.get(IdentityVerificationService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getSuggestions', () => {
    it('should return user suggestions excluding follows and blocks', async () => {
      const mockSuggestions = [
        {
          id: 'p1',
          username: 'user_s1',
          fullName: 'User S1',
          avatar: null,
          bio: null,
          user: { id: 's1', verificationLevel: 'BASIC' },
          _count: { followers: 10 },
        },
      ];
      mockPrismaService.profile.findMany
        .mockResolvedValueOnce([{ id: 'my-profile' }])
        .mockResolvedValueOnce(mockSuggestions);

      const limit = 10;
      const result = await service.getSuggestions('1', limit);
      expect(result).toHaveLength(1);
      expect(result[0].profileId).toBe('p1');
      expect(result[0].username).toBe('user_s1');
      // The reason is the ranking's own, as a code the app words.
      expect(result[0].reason).toBe('MOST_FOLLOWED');

      const suggestionCall = vi.mocked(mockPrismaService.profile.findMany).mock
        .calls[1][0] as any;
      expect(suggestionCall.where.userId).toEqual({ not: '1' });
      expect(suggestionCall.where.followers.none.followerId).toEqual({
        in: ['my-profile'],
      });
      expect(suggestionCall.take).toBe(limit);
      // Nor anyone they muted or asked not to see.
      expect(suggestionCall.where).toMatchObject({
        feedHiddenByAuthors: { none: { profileId: { in: ['my-profile'] } } },
        mutedBy: { none: { muterId: { in: ['my-profile'] } } },
      });
    });

    it.each([
      [false, 'a real account'],
      [true, 'a Test Account'],
    ])('suggests only accounts of the audience of %s (%s)', async (isTest) => {
      mockPrismaService.user.findUnique.mockResolvedValueOnce({
        isTestAccount: isTest,
      });
      mockPrismaService.profile.findMany
        .mockResolvedValueOnce([{ id: 'my-profile' }])
        .mockResolvedValueOnce([]);

      await service.getSuggestions('1');

      const where = (
        vi.mocked(mockPrismaService.profile.findMany).mock.calls[1][0] as any
      ).where;
      expect(where.user).toMatchObject({ isTestAccount: isTest });
    });

    it('suggests no banned, suspended, closed or deactivated account', async () => {
      const now = new Date('2026-10-28T12:00:00Z');
      vi.useFakeTimers({ now });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      mockPrismaService.user.findUnique.mockResolvedValueOnce({
        isTestAccount: false,
      });
      mockPrismaService.profile.findMany
        .mockResolvedValueOnce([{ id: 'my-profile' }])
        .mockResolvedValueOnce([]);

      await service.getSuggestions('1');

      const where = (
        vi.mocked(mockPrismaService.profile.findMany).mock.calls[1][0] as any
      ).where;
      expect(where.isAccountBanned).toBe(false);
      expect(where.OR).toEqual([
        { suspendedUntil: null },
        { suspendedUntil: { lt: now } },
      ]);
      expect(where.user).toMatchObject({
        isActive: true,
        deactivatedAt: null,
        deletedAt: null,
        isRootBanned: false,
      });
    });
  });

  describe('exportUserData', () => {
    it('throws error when user account or relations are not found', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);

      await expect(accountData.exportUserData('missing-user')).rejects.toThrow(
        'User not found',
      );
    });

    it('holds the promotions and campaigns the person paid for and the disputes of what they paid', async () => {
      mockPrismaService.user.findUnique
        .mockResolvedValueOnce({ id: 'u1', deviceSignals: [], signIns: [] })
        .mockResolvedValueOnce({ profiles: [] });
      paymentModels.promotion.findMany.mockResolvedValueOnce([
        { status: 'ACTIVE', refundedAt: new Date(0) },
        {
          status: 'CANCELLED',
          refundedAt: new Date(0),
          refundSkippedReason: 'nothing_owed',
        },
      ]);
      paymentModels.adCampaignPayment.findMany.mockResolvedValueOnce([
        { status: 'PAID', totalCents: 6050, termsVersion: '2026-12-23' },
      ]);
      paymentModels.paymentDispute.findMany.mockResolvedValueOnce([
        { amountCents: 300, reason: 'fraudulent', status: 'won' },
      ]);

      const data = await accountData.exportUserData('u1');

      expect(paymentModels.promotion.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { userId: 'u1' } }),
      );
      expect(paymentModels.adCampaignPayment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: 'u1' },
          select: expect.objectContaining({
            termsVersion: true,
            termsAcceptedAt: true,
          }),
        }),
      );
      expect(paymentModels.paymentDispute.findMany).toHaveBeenCalledWith({
        where: { userId: 'u1' },
        orderBy: { openedAt: 'asc' },
        select: {
          amountCents: true,
          currency: true,
          reason: true,
          status: true,
          openedAt: true,
          closedAt: true,
        },
      });
      expect(data.payments).toEqual({
        promotions: [
          { status: 'ACTIVE', refundedAt: new Date(0) },
          // Nothing was given back of it.
          { status: 'CANCELLED', refundedAt: null },
        ],
        adPayments: [
          { status: 'PAID', totalCents: 6050, termsVersion: '2026-12-23' },
        ],
        disputes: [{ amountCents: 300, reason: 'fraudulent', status: 'won' }],
      });
    });

    it('carries the version of the legal texts the person was last told about', async () => {
      mockPrismaService.user.findUnique
        .mockResolvedValueOnce({
          id: 'u1',
          deviceSignals: [],
          signIns: [],
          legalNoticeSeenVersion: '2026-12-05',
        })
        .mockResolvedValueOnce({ profiles: [] });

      const data = await accountData.exportUserData('u1');

      expect(
        mockPrismaService.user.findUnique.mock.calls[0][0].select
          .legalNoticeSeenVersion,
      ).toBe(true);
      expect(data.legalNoticeSeenVersion).toBe('2026-12-05');
      expect(data.legalNoticeSeen).toBe('2026-12-05');
    });

    it('carries the notice seen with a revision as its version and as recorded', async () => {
      mockPrismaService.user.findUnique
        .mockResolvedValueOnce({
          id: 'u1',
          deviceSignals: [],
          signIns: [],
          legalNoticeSeenVersion: '2026-12-27#2',
        })
        .mockResolvedValueOnce({ profiles: [] });

      const data = await accountData.exportUserData('u1');

      expect(data.legalNoticeSeenVersion).toBe('2026-12-27');
      expect(data.legalNoticeSeen).toBe('2026-12-27#2');
    });

    it('carries the topic inferred for each post, which every other read leaves out', async () => {
      mockPrismaService.user.findUnique
        .mockResolvedValueOnce({ id: 'u1', deviceSignals: [], signIns: [] })
        .mockResolvedValueOnce({
          profiles: [
            {
              id: 'pr1',
              posts: [{ id: 'post_1', topic: 'travel', media: [] }],
              messages: [],
            },
          ],
        });

      const data = (await accountData.exportUserData('u1')) as {
        profiles: { posts: { id: string; topic: string }[] }[];
      };

      const { posts, stories, comments } =
        mockPrismaService.user.findUnique.mock.calls[1][0].select.profiles
          .include;
      expect(posts.omit).toEqual({ topic: false, moderationNote: false });
      expect(comments.omit).toEqual({ moderationNote: false });
      expect(stories.select).toHaveProperty('moderationNote', true);
      expect(data.profiles[0].posts[0]).toMatchObject({
        id: 'post_1',
        topic: 'travel',
      });
    });

    it('carries the interests the person chose for their ads, and an empty set when none', async () => {
      const chosen = {
        topics: ['music', 'travel'],
        createdAt: new Date('2026-12-01T10:00:00Z'),
        updatedAt: new Date('2026-12-05T10:00:00Z'),
      };
      mockPrismaService.user.findUnique
        .mockResolvedValueOnce({
          id: 'u1',
          deviceSignals: [],
          signIns: [],
          adInterests: chosen,
        })
        .mockResolvedValueOnce({ profiles: [] });

      const data = await accountData.exportUserData('u1');

      expect(
        mockPrismaService.user.findUnique.mock.calls[0][0].select.adInterests,
      ).toEqual({
        select: { topics: true, createdAt: true, updatedAt: true },
      });
      expect(data.adInterests).toEqual(chosen);

      mockPrismaService.user.findUnique
        .mockResolvedValueOnce({ id: 'u2', deviceSignals: [], signIns: [] })
        .mockResolvedValueOnce({ profiles: [] });

      const none = await accountData.exportUserData('u2');

      expect(none.adInterests).toEqual({
        topics: [],
        createdAt: null,
        updatedAt: null,
      });
    });

    it('returns formatted GDPR safe data export', async () => {
      const mockAccount = {
        id: 'u_exp',
        email: 'exp@test.com',
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-02'),
        isActive: true,
        role: 'USER',
        dateOfBirth: new Date('1995-05-10'),
        identityVerifiedAt: new Date('2026-01-03'),
        emailVerified: true,
        signupCountry: 'ES',
        signupIp: '1.2.3.4',
        lastIp: '1.2.3.5',
        botLabeledAt: null,
        deviceSignals: [{ firstSeenAt: new Date(), lastSeenAt: new Date() }],
        signIns: [
          {
            email: 'exp@test.com',
            emailVerified: new Date('2026-01-01'),
            isTwoFactorEnabled: true,
            createdAt: new Date('2026-01-01'),
            profiles: [{ username: 'exporter' }],
            _count: { recoveryCodes: 9 },
            secondStepResets: [
              {
                state: 'STOPPED',
                checks: ['DATE_OF_BIRTH'],
                note: 'Wrote from the address of the account',
                createdAt: new Date('2026-05-01'),
              },
            ],
            passwordResetByEmailAt: new Date('2026-04-01'),
            // Never part of the export, whatever the row carries.
            password: 'hash',
            twoFactorSecret: 'secret',
            resetToken: 'token',
            recoveryCodes: [{ codeHash: 'hash' }],
          },
          {
            email: 'shop@test.com',
            emailVerified: null,
            isTwoFactorEnabled: false,
            createdAt: new Date('2026-02-01'),
            profiles: [{ username: 'exporter.shop' }],
            _count: { recoveryCodes: 0 },
            secondStepResets: [],
            passwordResetByEmailAt: null,
          },
        ],
      };

      const mockRelations = {
        profiles: [
          {
            id: 'prof_exp',
            username: 'exporter',
            posts: [
              { id: 'post_1', media: [], _count: { likes: 5, comments: 2 } },
            ],
            stories: [
              {
                id: 'st_1',
                url: 'https://cdn/st.jpg',
                mediaType: 'IMAGE',
                createdAt: new Date(),
                expiresAt: new Date(),
                isCloseFriendsOnly: false,
              },
            ],
            likes: [{ id: 'like_1', postId: 'post_1', createdAt: new Date() }],
            notifications: [],
            collections: [],
            followers: [{ follower: { username: 'fan1' } }],
            following: [{ following: { username: 'star1' } }],
            comments: [],
            bookmarks: [],
            messages: [
              { id: 'msg_1', content: 'cipher_hello', conversationId: 'c1' },
            ],
            liveStreams: [
              { title: 'Mine', replayUrl: '/uploads/r1', endedByStaff: false },
              { title: 'Ended', replayUrl: '/uploads/r2', endedByStaff: true },
            ],
            reports: [],
          },
        ],
        settings: { privacyLevel: 'PUBLIC' },
        appeals: [],
        sentTransactions: [
          {
            id: 'tx_s1',
            type: 'PROMOTION_PAYMENT',
            amount: 500,
            currency: 'EUR',
            status: 'COMPLETED',
            createdAt: new Date(),
          },
        ],
      };

      mockPrismaService.user.findUnique
        .mockResolvedValueOnce(mockAccount)
        .mockResolvedValueOnce(mockRelations);

      (mockAccount as Record<string, unknown>).profileActivities = [
        {
          action: 'POST_PUBLISHED',
          targetId: 'post-9',
          createdAt: new Date('2026-10-01'),
          profile: { username: 'shop' },
        },
      ];
      const res = await accountData.exportUserData('u_exp');
      // The lives each Profile scheduled and those it asked to be reminded
      // of are asked for with the Profile.
      const profilesArgs =
        mockPrismaService.user.findUnique.mock.calls[1][0].select.profiles
          .include;
      // A collection goes out with the description its owner wrote.
      expect(profilesArgs.collections.select).toMatchObject({
        name: true,
        description: true,
      });
      // The recording of a live ended by staff is told of, with no address.
      const [exported] = res.profiles as Array<{
        liveStreams: Array<{ replayUrl: string | null }>;
      }>;
      expect(exported.liveStreams.map((live) => live.replayUrl)).toEqual([
        '/uploads/r1',
        null,
      ]);
      // So are the lives it was the host of, with their recordings, and those
      // it was a guest in.
      expect(profilesArgs.liveStreams.select).toMatchObject({
        title: true,
        startedAt: true,
        recordingStatus: true,
        replayUrl: true,
        publishedAt: true,
      });
      // What became of the recording is the host's to know.
      expect(profilesArgs.liveGuestPlaces.select).toEqual({
        status: true,
        invitedAt: true,
        joinedAt: true,
        endedAt: true,
        toldRecorded: true,
        wasOnAir: true,
        stream: {
          select: {
            title: true,
            startedAt: true,
            host: { select: { username: true } },
          },
        },
      });
      expect(profilesArgs.scheduledLives.select).toEqual({
        title: true,
        audience: true,
        startsAt: true,
        status: true,
        createdAt: true,
      });
      expect(profilesArgs.scheduledLiveReminders.select).toEqual({
        createdAt: true,
        soonNotifiedAt: true,
        scheduledLive: {
          select: {
            title: true,
            startsAt: true,
            host: { select: { username: true } },
          },
        },
      });
      // Each Profile's own Favorites go with it; who chose it does not.
      expect(profilesArgs.favorites.select).toEqual({
        createdAt: true,
        favorite: { select: { username: true } },
      });
      expect(profilesArgs.favoriteOf).toBeUndefined();
      // The posts each Profile was invited to author too, and its answer.
      expect(profilesArgs.collaborations.select).toEqual({
        postId: true,
        status: true,
        invitedAt: true,
        respondedAt: true,
      });
      // What the person did on Business Profiles, as a member or owner.
      expect(res.teamActivity).toEqual([
        {
          action: 'POST_PUBLISHED',
          on: 'shop',
          targetId: 'post-9',
          at: new Date('2026-10-01'),
        },
      ]);
      // Every way the person signs in, and nothing secret about any.
      expect(res.signIns).toEqual([
        {
          email: 'exp@test.com',
          emailVerified: new Date('2026-01-01'),
          twoFactorEnabled: true,
          recoveryCodesLeft: 9,
          twoFactorResets: [
            {
              state: 'STOPPED',
              checks: ['DATE_OF_BIRTH'],
              note: 'Wrote from the address of the account',
              createdAt: new Date('2026-05-01'),
            },
          ],
          lastResetByEmailAt: new Date('2026-04-01'),
          createdAt: new Date('2026-01-01'),
          profiles: ['exporter'],
        },
        {
          email: 'shop@test.com',
          emailVerified: null,
          twoFactorEnabled: false,
          recoveryCodesLeft: 0,
          twoFactorResets: [],
          lastResetByEmailAt: null,
          createdAt: new Date('2026-02-01'),
          profiles: ['exporter.shop'],
        },
      ]);
      expect(JSON.stringify(res.signIns)).not.toMatch(
        /password|twoFactorSecret|resetToken|hash/,
      );
      // Of a second step that staff started to take off, what they checked
      // and wrote and how it ended. Not the link, nor who of the staff it was.
      const asked = mockPrismaService.user.findUnique.mock.calls
        .map(([args]) => args.select?.signIns?.select.secondStepResets?.select)
        .find(Boolean);
      expect(Object.keys(asked)).toEqual([
        'state',
        'checks',
        'note',
        'removesPasskeys',
        'afterObjection',
        'createdAt',
        'confirmedAt',
        'endsAt',
        'endedAt',
        'endedBy',
      ]);

      expect(res.id).toBe('u_exp');
      expect(res.email).toBe('exp@test.com');
      expect(res.network).toEqual(
        expect.objectContaining({ signupIp: '1.2.3.4', signupCountry: 'ES' }),
      );
      expect((res.devices as any).count).toBe(1);
      // The person receives what they wrote, not the stored ciphertext.
      expect((res.profiles as any[])[0].messages).toEqual([
        { id: 'msg_1', content: 'hello', conversationId: 'c1' },
      ]);
      // The IP retention in force.
      expect((res.network as any).note).toContain('90 days');
      expect(JSON.stringify(res)).not.toContain('life of the account');
      expect(res.sentTransactions).toHaveLength(1);
      expect(res).not.toHaveProperty('receivedTransactions');
    });

    it('holds everything else kept about the person, staff notes included, and never who on the staff acted', async () => {
      mockPrismaService.user.findUnique
        .mockResolvedValueOnce({
          id: 'u_exp',
          deviceSignals: [],
          signIns: [],
        })
        .mockResolvedValueOnce({
          profiles: [],
          settings: null,
          appeals: [],
          sentTransactions: [],
        });
      heldModels.profileStrike.findMany.mockResolvedValue([
        { kind: 'STRIKE', reason: 'SPAM' },
      ]);
      heldModels.riskCase.findMany.mockResolvedValue([{ score: 80 }]);
      heldModels.searchHistory.findMany.mockResolvedValue([{ query: 'cats' }]);
      heldModels.interactionEvent.findMany.mockResolvedValue([
        { eventType: 'VIEW' },
      ]);
      heldModels.postView.findMany.mockResolvedValue([{ postId: 'p1' }]);
      heldModels.storyView.findMany.mockResolvedValue([{ storyId: 's1' }]);
      heldModels.supportTicket.findMany.mockResolvedValue([
        { reference: 7, messages: [{ visibility: 'INTERNAL', body: 'n' }] },
      ]);
      heldModels.platformSubscription.findMany.mockResolvedValue([
        { status: 'ACTIVE', plan: { name: 'Pro' } },
      ]);
      heldModels.userExperiment.findMany.mockResolvedValue([
        { experimentKey: 'feed', variant: 'b' },
      ]);
      heldModels.companyVerification.findMany.mockResolvedValue([
        {
          status: 'PENDING',
          legalName: 'Acme SL',
          taxId: 'cipher_750102001801',
          registrationNumber: null,
        },
      ]);
      heldModels.staffNote.findMany.mockResolvedValue([
        { body: 'Asked twice about a refund', createdAt: new Date() },
      ]);
      heldModels.pushSubscription.findMany.mockResolvedValue([
        { createdAt: new Date() },
      ]);
      heldModels.nativePushToken.findMany.mockResolvedValue([
        { platform: 'ios', createdAt: new Date(), lastSeenAt: new Date() },
      ]);

      const res = (await accountData.exportUserData('u_exp')) as any;

      expect(res.warningsAndStrikes).toHaveLength(1);
      expect(res.spamReviewCases[0].score).toBe(80);
      expect(res.searchHistory[0].query).toBe('cats');
      expect(res.activity.interactions).toHaveLength(1);
      expect(res.activity.postViews).toHaveLength(1);
      expect(res.activity.storyViews).toHaveLength(1);
      expect(res.supportRequests[0].reference).toBe(7);
      expect(res.platformPlans[0].plan.name).toBe('Pro');
      expect(res.companyVerifications[0].legalName).toBe('Acme SL');
      // The numbers are stored encrypted; the person gets theirs in full.
      expect(res.companyVerifications[0]).toMatchObject({
        taxId: '750102001801',
        registrationNumber: null,
      });
      // Where the company is registered and the numbers it gave there are
      // the person's data too.
      expect(
        heldModels.companyVerification.findMany.mock.calls[0][0].select,
      ).toMatchObject({
        country: true,
        taxId: true,
        registrationNumber: true,
        registryDocumentIssuedOn: true,
        // When it was withdrawn or ended, which starts its 12 months.
        withdrawnAt: true,
        endedAt: true,
      });
      // Of its documents, which ones are kept, never their content.
      expect(
        heldModels.companyVerification.findMany.mock.calls[0][0].select
          .documents.select,
      ).toEqual({ fileName: true, contentType: true, createdAt: true });
      // The export reads no founding-creator application and no free-year
      // mark on a plan.
      expect(res).not.toHaveProperty('foundingCreatorApplications');
      expect(
        heldModels.platformSubscription.findMany.mock.calls[0][0].select,
      ).not.toHaveProperty('foundingCreatorYear');
      expect(res.experiments[0].variant).toBe('b');
      expect(res.staffNotes[0].body).toBe('Asked twice about a refund');
      expect(res.pushDevices.browsers).toHaveLength(1);
      expect(res.pushDevices.apps[0].platform).toBe('ios');
      // Never the keys or tokens of a device.
      expect(heldModels.nativePushToken.findMany).toHaveBeenCalledWith({
        where: { userId: 'u_exp' },
        select: { platform: true, createdAt: true, lastSeenAt: true },
      });
      expect(heldModels.pushSubscription.findMany).toHaveBeenCalledWith({
        where: { userId: 'u_exp' },
        select: { createdAt: true },
      });

      // Read by the account's id or its Profiles; staff who acted are not
      // selected.
      expect(heldModels.staffNote.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: 'u_exp' },
          select: { body: true, createdAt: true },
        }),
      );
      expect(heldModels.profileStrike.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { profile: { userId: 'u_exp' } } }),
      );
      for (const model of [
        heldModels.profileStrike,
        heldModels.riskCase,
        heldModels.staffNote,
      ]) {
        const { select } = model.findMany.mock.calls[0][0];
        expect(select).not.toHaveProperty('adminId');
        expect(select).not.toHaveProperty('reviewedById');
        expect(select).not.toHaveProperty('authorId');
      }
    });

    it('holds every answer about how ads are chosen, as the proof of consent', async () => {
      mockPrismaService.user.findUnique
        .mockResolvedValueOnce({ id: 'u_ads', deviceSignals: [], signIns: [] })
        .mockResolvedValueOnce({
          profiles: [],
          settings: null,
          appeals: [],
          sentTransactions: [],
        });
      const answers = [
        {
          choice: 'PERSONALISED',
          textVersion: '2026-11-22',
          locale: 'es',
          source: 'PROMPT',
          createdAt: new Date('2026-12-01T10:00:00Z'),
        },
        {
          choice: 'GENERAL',
          textVersion: '2026-11-22',
          locale: 'es',
          source: 'SETTINGS',
          createdAt: new Date('2026-12-05T10:00:00Z'),
        },
      ];
      heldModels.adConsent.findMany.mockResolvedValue(answers);
      const objection = { createdAt: new Date('2026-12-06T10:00:00Z') };
      heldModels.adContextObjection.findUnique.mockResolvedValue(objection);

      const res = (await accountData.exportUserData('u_ads')) as any;

      expect(res.adConsents).toEqual(answers);
      expect(res.adContextObjection).toEqual(objection);
      // The person's own answers, in the order written, with the text shown.
      expect(heldModels.adConsent.findMany).toHaveBeenCalledWith({
        where: { userId: 'u_ads' },
        orderBy: { seq: 'asc' },
        select: {
          choice: true,
          textVersion: true,
          locale: true,
          source: true,
          createdAt: true,
        },
      });
    });

    it('holds the ads and promotions shown to the person, and the advertisers they hid', async () => {
      mockPrismaService.user.findUnique
        .mockResolvedValueOnce({ id: 'u_seen', deviceSignals: [], signIns: [] })
        .mockResolvedValueOnce({
          profiles: [],
          settings: null,
          appeals: [],
          sentTransactions: [],
        });
      const at = new Date('2026-12-06T00:00:00Z');
      const seen = { day: at, views: 2, clicked: true };
      const profile = { username: 'acme' };
      heldModels.hiddenAdvertiser.findMany.mockResolvedValueOnce([
        { createdAt: at, profile },
      ]);
      heldModels.adImpression.findMany.mockResolvedValueOnce([
        {
          ...seen,
          adId: 'ad',
          placement: 'FEED',
          ad: { adSet: { campaign: { profile } } },
        },
      ]);
      const withdrawn = {
        reason: 'FRAUD',
        explanation: 'Cards',
        createdAt: at,
      };
      heldModels.adAccessWithdrawal.findMany.mockResolvedValueOnce([withdrawn]);
      const test = { withheld: false, startedOn: at, cameBack: null };
      heldModels.adRetention.findUnique.mockResolvedValueOnce(test);
      const target = { targetType: 'POST', targetId: 'post' };
      heldModels.promotionView.findMany.mockResolvedValueOnce([
        { ...seen, promotionId: 'promo', promotion: target },
      ]);

      const res = (await accountData.exportUserData('u_seen')) as any;

      expect(res.hiddenAdvertisers).toEqual([
        { advertiser: 'acme', hiddenAt: at },
      ]);
      expect(res.adAccessWithdrawals).toEqual([withdrawn]);
      expect(res.adRetentionTest).toEqual(test);
      expect(res.adsShown).toEqual([
        { ...seen, adId: 'ad', placement: 'FEED', advertiser: 'acme' },
      ]);
      expect(res.promotionsShown).toEqual([
        { ...seen, promotionId: 'promo', ...target },
      ]);
      for (const model of [
        heldModels.hiddenAdvertiser,
        heldModels.adAccessWithdrawal,
        heldModels.adImpression,
        heldModels.promotionView,
      ]) {
        expect(model.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: { userId: 'u_seen' } }),
        );
      }
    });

    it('holds the advertising campaigns of the account’s Profiles, with their ad sets and ads', async () => {
      mockPrismaService.user.findUnique
        .mockResolvedValueOnce({ id: 'u_adv', deviceSignals: [], signIns: [] })
        .mockResolvedValueOnce({
          profiles: [],
          settings: null,
          appeals: [],
          sentTransactions: [],
        });
      const campaigns = [
        { name: 'Autumn', adSets: [{ name: 'Spain', ads: [{ name: 'A' }] }] },
      ];
      heldModels.adCampaign.findMany.mockResolvedValue(campaigns);

      const res = (await accountData.exportUserData('u_adv')) as any;

      expect(res.adCampaigns).toEqual(campaigns);
      const [query] = heldModels.adCampaign.findMany.mock.calls[0];
      // Never who of the staff decided about an ad.
      expect(JSON.stringify(query.select)).not.toMatch(/review(ed|er)(By|Id)/i);
      expect(query.where).toEqual({ profile: { userId: 'u_adv' } });
      // What the person wrote at each level, the political answer included.
      expect(query.select).toMatchObject({
        name: true,
        objective: true,
        status: true,
        adSets: {
          select: {
            budgetCents: true,
            startsOn: true,
            endsOn: true,
            countries: true,
            languages: true,
            topics: true,
            placements: true,
            ads: {
              select: {
                postId: true,
                destinationUrl: true,
                payerName: true,
                political: true,
                politicalDeclaredAt: true,
                // What staff decided about it, and why.
                reviewStatus: true,
                submittedAt: true,
                reviewedAt: true,
                rejectionRule: true,
                rejectionReason: true,
              },
            },
          },
        },
      });
    });
  });

  describe('deleteScheduledUser', () => {
    const storedFile = { findMany: vi.fn() };
    const participant = {
      findMany: vi.fn(),
      count: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    };
    const conversation = { findUnique: vi.fn() };
    const message = { create: vi.fn() };
    const promotionWrites = {
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    };
    beforeEach(() => {
      mockPrismaService.user.updateMany.mockResolvedValue({ count: 1 });
      heldModels.adCampaign.findMany.mockResolvedValue([]);
      heldModels.adConsent.findMany.mockResolvedValue([]);
      heldModels.adContextObjection.findUnique.mockResolvedValue(null);
      heldModels.adConsentProof.createMany.mockClear();
      message.create.mockImplementation(
        ({ data }: { data: { conversationId: string; senderId: string } }) =>
          Promise.resolve({ id: 'notice-1', ...data }),
      );
      (mockPrismaService as Record<string, unknown>).message = message;
      Object.assign(paymentModels.promotion, promotionWrites);
      storedFile.findMany.mockResolvedValue([
        { key: '/uploads/own-1.jpg' },
        { key: '/uploads/own-2.mp4' },
      ]);
      participant.findMany.mockResolvedValue([]);
      (mockPrismaService as Record<string, unknown>).storedFile = storedFile;
      (mockPrismaService as Record<string, unknown>).participant = participant;
      (mockPrismaService as Record<string, unknown>).conversation =
        conversation;
    });

    it('names a new admin for each group the account administered, in the same transaction', async () => {
      participant.findMany.mockResolvedValueOnce([
        { conversationId: 'group-1' },
      ]);
      conversation.findUnique.mockResolvedValueOnce({ isGroup: true });
      participant.count.mockResolvedValueOnce(0);
      participant.findFirst.mockResolvedValueOnce({
        id: 'part-oldest',
        profileId: 'p-oldest',
      });
      participant.updateMany.mockResolvedValueOnce({ count: 1 });
      mockPrismaService.user.deleteMany.mockResolvedValue({ count: 1 });
      // Everyone left in the group, read once the erasure commits.
      participant.findMany.mockResolvedValueOnce([{ profileId: 'p-oldest' }]);

      await expect(accountErasure.deleteScheduledUser('u_admin')).resolves.toBe(
        true,
      );

      expect(participant.findMany).toHaveBeenCalledWith({
        where: {
          isAdmin: true,
          profile: { userId: 'u_admin' },
          conversation: { isGroup: true },
        },
        select: { conversationId: true },
      });
      // Read before the cascade removes the account's participation.
      expect(participant.findMany.mock.invocationCallOrder[0]).toBeLessThan(
        mockPrismaService.user.deleteMany.mock.invocationCallOrder[0],
      );
      expect(participant.updateMany).toHaveBeenCalledWith({
        where: { id: 'part-oldest', deletedAt: null, isAdmin: false },
        data: { isAdmin: true },
      });
      // The group is told who its new admin is.
      expect(message.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            conversationId: 'group-1',
            senderId: 'p-oldest',
            content: '',
            kind: 'ADMIN_GRANTED',
          },
        }),
      );
      expect(mockEventEmitter.emit).toHaveBeenCalledWith('chat.message.sent', {
        participants: [{ profileId: 'p-oldest' }],
        payload: expect.objectContaining({
          conversationId: 'group-1',
          senderId: 'p-oldest',
          kind: 'ADMIN_GRANTED',
        }),
      });
    });

    it('tells no group anything when the account was restored meanwhile', async () => {
      participant.findMany.mockResolvedValueOnce([
        { conversationId: 'group-1' },
      ]);
      mockPrismaService.user.updateMany.mockResolvedValue({ count: 0 });
      mockEventEmitter.emit.mockClear();

      await expect(accountErasure.deleteScheduledUser('u_back')).resolves.toBe(
        false,
      );

      expect(message.create).not.toHaveBeenCalled();
      expect(mockEventEmitter.emit).not.toHaveBeenCalledWith(
        'chat.message.sent',
        expect.anything(),
      );
    });

    it('deletes the account and queues every file its Profiles uploaded, in one transaction', async () => {
      mockPrismaService.user.deleteMany.mockResolvedValue({ count: 1 });
      const res = await accountErasure.deleteScheduledUser('u_sched');
      expect(res).toBe(true);
      expect(mockPrismaService.user.deleteMany).toHaveBeenCalledWith({
        where: {
          id: 'u_sched',
          isActive: false,
          OR: [
            { scheduledDeletionAt: { not: null } },
            { deletedAt: { not: null } },
          ],
        },
      });
      // From the record of its own files, not the addresses its rows name.
      expect(storedFile.findMany).toHaveBeenCalledWith({
        where: { profile: { userId: 'u_sched' } },
        select: { key: true },
      });
      expect(mockUploadsService.scheduleMediaDeletion).toHaveBeenCalledWith(
        ['/uploads/own-1.jpg', '/uploads/own-2.mp4'],
        { tx: mockPrismaService },
      );
    });

    it('lets go of its company applications, except the approved ones, which end when the person deleted the account', async () => {
      const { companyVerification } = heldModels;
      const deletedAt = new Date('2026-11-20T10:00:00Z');
      const now = new Date('2026-12-20T10:00:00Z');
      vi.useFakeTimers();
      vi.setSystemTime(now);
      try {
        mockPrismaService.user.deleteMany.mockResolvedValue({ count: 1 });
        for (const [account, endedAt] of [
          [{ deletedAt }, deletedAt],
          // Scheduled without that moment: it ends now.
          [{ deletedAt: null }, now],
          [null, now],
        ] as const) {
          companyVerification.deleteMany.mockClear();
          companyVerification.updateMany.mockClear();
          mockPrismaService.user.deleteMany.mockClear();
          mockPrismaService.user.findUnique.mockResolvedValueOnce(account);

          await accountErasure.deleteScheduledUser('u_sched');

          expect(companyVerification.deleteMany).toHaveBeenCalledWith({
            where: {
              profile: { is: { userId: 'u_sched' } },
              status: { notIn: ['APPROVED', 'REPLACED'] },
            },
          });
          // An end written before its Profile was a Business Profile again
          // does not count.
          expect(companyVerification.updateMany).toHaveBeenNthCalledWith(1, {
            where: {
              status: 'APPROVED',
              endedAt: { not: null },
              profile: { is: { userId: 'u_sched', accountType: 'BUSINESS' } },
            },
            data: { endedAt: null },
          });
          expect(companyVerification.updateMany).toHaveBeenNthCalledWith(2, {
            where: {
              profile: { is: { userId: 'u_sched' } },
              status: { in: ['APPROVED', 'REPLACED'] },
              endedAt: null,
            },
            data: { endedAt },
          });
          // Before its Profiles go, or they could not be found.
          expect(
            companyVerification.updateMany.mock.invocationCallOrder[1],
          ).toBeLessThan(
            mockPrismaService.user.deleteMany.mock.invocationCallOrder[0],
          );
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps for three years only the proof of what it answered about its ads', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-24T10:00:00Z'));
      try {
        const answeredAt = new Date('2026-12-01T10:00:00Z');
        heldModels.adConsent.findMany.mockResolvedValue([
          { choice: 'PERSONALISED', textVersion: 'v1', createdAt: answeredAt },
        ]);
        mockPrismaService.user.findUniqueOrThrow.mockResolvedValue({
          email: 'Ana@Example.com ',
        });
        mockPrismaService.user.deleteMany.mockClear();
        mockPrismaService.user.deleteMany.mockResolvedValue({ count: 1 });

        await accountErasure.deleteScheduledUser('u_sched');

        expect(heldModels.adConsentProof.createMany).toHaveBeenCalledWith({
          data: [
            {
              personKey: 'ad-consent-proof:ana@example.com',
              choice: 'PERSONALISED',
              textVersion: 'v1',
              answeredAt,
              eraseAfter: new Date('2029-12-24T10:00:00Z'),
            },
          ],
        });
        // Before the answers go with the account.
        expect(
          heldModels.adConsentProof.createMany.mock.invocationCallOrder[0],
        ).toBeLessThan(
          mockPrismaService.user.deleteMany.mock.invocationCallOrder[0],
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps the proof of an objection to ads chosen by context, answered or not', async () => {
      const objectedAt = new Date('2026-12-02T10:00:00Z');
      heldModels.adContextObjection.findUnique.mockResolvedValue({
        createdAt: objectedAt,
      });
      mockPrismaService.user.findUniqueOrThrow.mockResolvedValue({
        email: 'ana@example.com',
      });
      mockPrismaService.user.deleteMany.mockResolvedValue({ count: 1 });

      vi.useFakeTimers();
      try {
        // Not before the Privacy Policy says so.
        vi.setSystemTime(new Date('2027-01-19T23:59:59Z'));
        await accountErasure.deleteScheduledUser('u_sched');
        expect(heldModels.adConsentProof.createMany).not.toHaveBeenCalled();

        vi.setSystemTime(new Date('2027-01-20T00:00:00Z'));
        await accountErasure.deleteScheduledUser('u_sched');
      } finally {
        vi.useRealTimers();
      }

      expect(heldModels.adContextObjection.findUnique).toHaveBeenCalledWith({
        where: { userId: 'u_sched' },
        select: { createdAt: true },
      });
      expect(heldModels.adConsentProof.createMany).toHaveBeenCalledWith({
        data: [
          {
            personKey: 'ad-consent-proof:ana@example.com',
            choice: null,
            textVersion: null,
            answeredAt: objectedAt,
            eraseAfter: new Date('2030-01-20T00:00:00Z'),
          },
        ],
      });
    });

    it('keeps no proof of who never answered, nor of an account restored meanwhile', async () => {
      mockPrismaService.user.deleteMany.mockResolvedValue({ count: 1 });
      await accountErasure.deleteScheduledUser('u_sched');

      heldModels.adConsent.findMany.mockResolvedValue([
        { choice: 'GENERAL', textVersion: 'v1', createdAt: new Date() },
      ]);
      mockPrismaService.user.updateMany.mockResolvedValue({ count: 0 });
      await accountErasure.deleteScheduledUser('u_back');

      expect(heldModels.adConsentProof.createMany).not.toHaveBeenCalled();
    });

    it('queues the files of a large account in batches of five hundred', async () => {
      storedFile.findMany.mockResolvedValueOnce(
        Array.from({ length: 1201 }, (_, i) => ({ key: `/uploads/${i}.jpg` })),
      );
      mockPrismaService.user.deleteMany.mockResolvedValue({ count: 1 });

      await accountErasure.deleteScheduledUser('u_big');

      const batches = mockUploadsService.scheduleMediaDeletion.mock.calls.map(
        ([keys]) => keys.length,
      );
      expect(batches).toEqual([500, 500, 201]);
    });

    it('works out what its campaigns did not spend before they are gone, and ends its promotions, only once the account is held', async () => {
      await accountErasure.deleteScheduledUser('u_sched');

      const { updateMany, deleteMany } = mockPrismaService.user;
      const { findMany } = heldModels.adCampaign;
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ profile: { userId: 'u_sched' } }),
        }),
      );
      const [held, ended, letGo, promotionsEnded, deleted] = [
        updateMany,
        findMany,
        paymentModels.adCampaignPayment.updateMany,
        promotionWrites.updateMany,
        deleteMany,
      ].map((query) => query.mock.invocationCallOrder.at(-1) ?? 0);
      expect(held).toBeLessThan(ended);
      expect(ended).toBeLessThan(letGo);
      expect(letGo).toBeLessThan(promotionsEnded);
      expect(promotionsEnded).toBeLessThan(deleted);
    });

    it('erases nothing when the account was restored meanwhile', async () => {
      mockPrismaService.user.updateMany.mockResolvedValue({ count: 0 });
      mockPrismaService.user.deleteMany.mockClear();
      heldModels.adCampaign.findMany.mockClear();
      const res = await accountErasure.deleteScheduledUser('u_restored');
      expect(res).toBe(false);
      expect(mockPrismaService.user.deleteMany).not.toHaveBeenCalled();
      expect(heldModels.adCampaign.findMany).not.toHaveBeenCalled();
      expect(mockUploadsService.scheduleMediaDeletion).not.toHaveBeenCalled();
    });
  });

  describe('scheduleDeletion and cancelScheduledDeletion', () => {
    it('scheduleDeletion atomically enqueues job and updates user', async () => {
      mockPrismaService.user.update.mockResolvedValue({});
      mockPrismaService.signIn.findMany.mockResolvedValueOnce([
        { id: 'sign-in-1' },
        { id: 'sign-in-2' },
      ]);

      const result = await accountErasure.scheduleDeletion('user-abc');

      expect(result).toBeInstanceOf(Date);
      // A request to take the second step off any of its sign-ins stops.
      expect(mockPrismaService.secondStepReset.updateMany).toHaveBeenCalledWith(
        {
          where: expect.objectContaining({
            signInId: { in: ['sign-in-1', 'sign-in-2'] },
            removesPasskeys: false,
          }),
          data: expect.objectContaining({
            state: 'STOPPED',
            endedBy: 'ACCOUNT_DELETION',
          }),
        },
      );
      expect(mockPrismaService.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'user-abc' },
          data: expect.objectContaining({ isActive: false }),
        }),
      );
      expect(mockPrismaService.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-abc' },
      });
      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        'user.session.terminate',
        expect.objectContaining({ userId: 'user-abc' }),
      );
      expect(mockOutboxService.enqueue).toHaveBeenCalled();
      expect(mockOutboxService.triggerImmediatePublish).toHaveBeenCalled();
      // Its Profiles no longer show an active account.
      expect(mockPrismaService.profile.findMany).toHaveBeenCalledWith({
        where: { userId: 'user-abc' },
        select: { username: true },
      });
    });

    it('eraseNow queues the hard delete at once, with its own job id, through the same transaction', async () => {
      mockPrismaService.user.update.mockResolvedValue({});

      const at = await accountErasure.eraseNow('user-now');

      expect(at).toBeInstanceOf(Date);
      expect(mockPrismaService.user.update).toHaveBeenCalledWith({
        where: { id: 'user-now' },
        data: {
          isActive: false,
          deletedAt: expect.any(Date),
          scheduledDeletionAt: at,
        },
      });
      expect(mockPrismaService.refreshToken.deleteMany).toHaveBeenCalledWith({
        where: { userId: 'user-now' },
      });
      // Not delete-<id>: a deletion the person scheduled earlier, still
      // delayed under that id, must not hold this one back.
      expect(mockOutboxService.enqueue).toHaveBeenCalledWith(
        mockPrismaService,
        expect.objectContaining({
          queueName: 'users-processing',
          eventName: 'hard-delete-user',
          payload: { userId: 'user-now' },
          options: expect.objectContaining({
            delay: 0,
            jobId: 'delete-now-user-now',
          }),
        }),
      );
      expect(mockEventEmitter.emit).toHaveBeenCalledWith(
        'user.session.terminate',
        { userId: 'user-now', reason: 'Account deleted by staff' },
      );
      expect(mockPrismaService.profile.findMany).toHaveBeenCalledWith({
        where: { userId: 'user-now' },
        select: { username: true },
      });
    });

    it('cancelScheduledDeletion throws error when user not found', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      await expect(
        accountErasure.cancelScheduledDeletion('missing-cancel'),
      ).rejects.toThrow('User not found');
    });

    it('cancelScheduledDeletion throws error when no scheduled deletion exists', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u_no_sched',
        scheduledDeletionAt: null,
      });
      await expect(
        accountErasure.cancelScheduledDeletion('u_no_sched'),
      ).rejects.toThrow('No scheduled deletion to cancel');
    });

    it('cancelScheduledDeletion throws error when grace window has expired', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u_expired',
        scheduledDeletionAt: new Date(Date.now() - 10000),
      });
      await expect(
        accountErasure.cancelScheduledDeletion('u_expired'),
      ).rejects.toThrow('Deletion grace window has expired');
    });

    it('cancelScheduledDeletion successfully restores user and removes job', async () => {
      const futureDate = new Date(Date.now() + 1000000);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u_restore',
        scheduledDeletionAt: futureDate,
      });
      mockPrismaService.user.update.mockResolvedValue({});
      const mockJob = { remove: vi.fn().mockResolvedValue(undefined) };
      mockUsersQueue.getJob.mockResolvedValue(mockJob);

      const res = await accountErasure.cancelScheduledDeletion('u_restore');
      // Its Profiles show the account active again.
      expect(mockPrismaService.profile.findMany).toHaveBeenCalledWith({
        where: { userId: 'u_restore' },
        select: { username: true },
      });

      expect(res).toEqual({
        success: true,
        message: 'Account restoration scheduled deletion cancelled',
      });
      expect(mockPrismaService.user.update).toHaveBeenCalledWith({
        where: { id: 'u_restore' },
        data: {
          isActive: true,
          deletedAt: null,
          scheduledDeletionAt: null,
        },
      });
      expect(mockJob.remove).toHaveBeenCalled();
    });

    it('cancelScheduledDeletion handles job removal error gracefully', async () => {
      const futureDate = new Date(Date.now() + 1000000);
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u_restore_job_err',
        scheduledDeletionAt: futureDate,
      });
      mockPrismaService.user.update.mockResolvedValue({});
      mockUsersQueue.getJob.mockRejectedValue(
        new Error('Job not found in queue'),
      );

      const res =
        await accountErasure.cancelScheduledDeletion('u_restore_job_err');
      expect(res.success).toBe(true);
    });
  });

  describe('updateLocale', () => {
    it('stores the language and returns only it', async () => {
      mockPrismaService.user.update.mockResolvedValue({ locale: 'en' });

      await expect(userSettings.updateLocale('u_loc', 'en')).resolves.toEqual({
        locale: 'en',
      });
      expect(mockPrismaService.user.update).toHaveBeenCalledWith({
        where: { id: 'u_loc' },
        data: { locale: 'en' },
        select: { locale: true },
      });
    });
  });

  describe('markLegalNoticeSeen', () => {
    // The column keeps the notice whole, revision included; the answer says
    // the version alone in legalNoticeSeenVersion, which app bundles from
    // before revisions compare with LEGAL_TEXTS_VERSION (given the revision
    // they would show the notice at every launch), and the whole value in
    // legalNoticeSeen, which the current app compares.
    it('stores the notice of the legal texts in force whole, and answers its version and the whole value', async () => {
      expect(LEGAL_NOTICE_SEEN).toBe('2027-01-20');
      mockPrismaService.user.findUnique.mockResolvedValue({
        legalNoticeSeenVersion: LEGAL_NOTICE_SEEN,
      });

      await expect(
        userSettings.markLegalNoticeSeen('u_legal', LEGAL_NOTICE_SEEN),
      ).resolves.toEqual({
        legalNoticeSeenVersion: '2027-01-20',
        legalNoticeSeen: '2027-01-20',
      });
      expect(mockPrismaService.user.updateMany).toHaveBeenLastCalledWith({
        where: {
          id: 'u_legal',
          OR: [
            { legalNoticeSeenVersion: null },
            { legalNoticeSeenVersion: { notIn: [] } },
          ],
        },
        data: { legalNoticeSeenVersion: LEGAL_NOTICE_SEEN },
      });
    });

    // The app of today, not updated after a later change of the texts, names
    // its own notice: it is recorded, but not over the later one.
    it('records an earlier notice an app names, never over a later one', async () => {
      const notices = LEGAL_NOTICES as string[];
      notices.push('2027-06-01');
      try {
        mockPrismaService.user.findUnique.mockResolvedValue({
          legalNoticeSeenVersion: '2027-06-01',
        });

        await expect(
          userSettings.markLegalNoticeSeen('u_legal', '2026-12-27#2'),
        ).resolves.toEqual({
          legalNoticeSeenVersion: '2027-06-01',
          legalNoticeSeen: '2027-06-01',
        });
        expect(mockPrismaService.user.updateMany).toHaveBeenLastCalledWith({
          where: {
            id: 'u_legal',
            OR: [
              { legalNoticeSeenVersion: null },
              {
                legalNoticeSeenVersion: {
                  notIn: ['2026-12-27#3', '2027-01-20', '2027-06-01'],
                },
              },
            ],
          },
          data: { legalNoticeSeenVersion: '2026-12-27#2' },
        });
      } finally {
        notices.pop();
      }
    });

    // Each notice an app in use may name stays known: without it, an app not
    // updated could neither sign anyone up nor close its card. A new notice
    // is added to this list, never put in place of another.
    it('knows every notice ever named, the one of the texts in force last', () => {
      expect(LEGAL_NOTICES).toEqual([
        '2026-12-27#2',
        '2026-12-27#3',
        '2027-01-20',
      ]);
      expect(LEGAL_NOTICES.at(-1)).toBe(LEGAL_NOTICE_SEEN);
      expect(new Set(LEGAL_NOTICES).size).toBe(LEGAL_NOTICES.length);
    });

    // An old app bundle may have shown the notice of earlier texts: the
    // record keeps what the person is known to have been shown, a revision
    // acknowledged in the app of today included.
    it.each([
      ['never told', null, null, null],
      ['told of earlier texts', '2026-12-05', '2026-12-05', '2026-12-05'],
      ['told of a revision', '2026-12-27#2', '2026-12-27', '2026-12-27#2'],
    ])(
      'records nothing when the app does not say which notice it showed (%s)',
      async (_who, kept, version, whole) => {
        mockPrismaService.user.update.mockClear();
        mockPrismaService.user.updateMany.mockClear();
        mockPrismaService.user.findUnique.mockResolvedValue({
          legalNoticeSeenVersion: kept,
        });

        await expect(
          userSettings.markLegalNoticeSeen('u_legal'),
        ).resolves.toEqual({
          legalNoticeSeenVersion: version,
          legalNoticeSeen: whole,
        });
        expect(mockPrismaService.user.update).not.toHaveBeenCalled();
        expect(mockPrismaService.user.updateMany).not.toHaveBeenCalled();
      },
    );

    it('answers 404 when the account is gone', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);

      await expect(userSettings.markLegalNoticeSeen('u_legal')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('legalNoticeSeenFields', () => {
    it.each([
      ['2026-12-27#2', '2026-12-27', '2026-12-27#2'],
      ['2026-12-05', '2026-12-05', '2026-12-05'],
      [null, null, null],
      [undefined, null, null],
    ])(
      'says the recorded %s as version %s and seen %s',
      (recorded, version, seen) => {
        expect(legalNoticeSeenFields(recorded)).toEqual({
          legalNoticeSeenVersion: version,
          legalNoticeSeen: seen,
        });
      },
    );
  });

  describe('getSettings and updateSettings', () => {
    const tx = {
      userSettings: { upsert: vi.fn() },
      profile: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
      follow: { updateMany: vi.fn() },
    };

    beforeEach(() => {
      vi.clearAllMocks();
      mockPrismaService.userSettings.findUnique.mockResolvedValue({
        userId: 'u-1',
        // What the person's row still holds is never what is answered.
        privacyLevel: 'PUBLIC',
        pushNotifications: true,
        emailNotifications: false,
      });
      mockPrismaService.profile.findFirst.mockResolvedValue({
        id: 'p-1',
        privacyLevel: 'PRIVATE',
        pushNotifications: false,
        pushLikes: false,
        pushComments: true,
        pushFollows: true,
        pushMessages: false,
        pushLive: true,
        accountType: AccountType.PERSONAL,
        postsInSearchEngines: true,
        user: { dateOfBirth: new Date('1990-01-01T00:00:00.000Z') },
      });
      mockPrismaService.$transaction.mockImplementation(
        async (fn: (client: typeof tx) => unknown) => fn(tx),
      );
      tx.profile.findUnique.mockResolvedValue({ privacyLevel: 'PRIVATE' });
      tx.follow.updateMany.mockResolvedValue({ count: 2 });
    });

    it('answers the private choice and the push switch of the Profile the session acts as', async () => {
      const res = await userSettings.getSettings('u-1', 'p-1');

      expect(mockPrismaService.profile.findFirst).toHaveBeenCalledWith({
        where: { id: 'p-1', userId: 'u-1' },
        select: {
          privacyLevel: true,
          saveStoriesToArchive: true,
          allowStoryShares: true,
          pushNotifications: true,
          pushLikes: true,
          pushComments: true,
          pushFollows: true,
          pushMessages: true,
          pushLive: true,
          mentionsFrom: true,
          tagsFrom: true,
          manualTagApproval: true,
          messageRequests: true,
          accountType: true,
          postsInSearchEngines: true,
          user: { select: { dateOfBirth: true } },
        },
      });
      expect(res.privacyLevel).toBe('PRIVATE');
      expect(res).toMatchObject({
        pushNotifications: false,
        pushLikes: false,
        pushComments: true,
        pushFollows: true,
        pushMessages: false,
        pushLive: true,
      });
      // The email switch stays with the person.
      expect(res.emailNotifications).toBe(false);
      expect(mockPrismaService.userSettings.create).not.toHaveBeenCalled();
    });

    it('creates the settings of a person who has none', async () => {
      mockPrismaService.userSettings.findUnique.mockResolvedValue(null);
      mockPrismaService.userSettings.create.mockResolvedValue({
        userId: 'u-new',
      });

      const res = await userSettings.getSettings('u-new', 'p-1');

      expect(mockPrismaService.userSettings.create).toHaveBeenCalledWith({
        data: { userId: 'u-new' },
      });
      expect(res.userId).toBe('u-new');
    });

    it("saves what is the person's on the person and what is the Profile's on the Profile", async () => {
      await userSettings.updateSettings('u-1', 'p-1', {
        privacyLevel: VisibilityDto.PUBLIC,
        contentPreference: ContentPreferenceDto.MATURE,
        blurSensitiveContent: false,
        emailNotifications: false,
        newsletter: false,
        pushNotifications: true,
        pushLive: false,
        isOnboarded: true,
        country: 'ES',
      });

      expect(tx.userSettings.upsert).toHaveBeenCalledWith({
        where: { userId: 'u-1' },
        update: {
          contentPreference: ContentRating.MATURE,
          blurSensitiveContent: false,
          emailNotifications: false,
          newsletter: false,
          country: 'ES',
          isOnboarded: true,
        },
        create: {
          userId: 'u-1',
          contentPreference: ContentRating.MATURE,
          blurSensitiveContent: false,
          emailNotifications: false,
          newsletter: false,
          country: 'ES',
          isOnboarded: true,
        },
      });
      expect(tx.profile.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        // Only the switches sent change.
        data: { pushNotifications: true, pushLive: false },
      });
      expect(tx.profile.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: { privacyLevel: Visibility.PUBLIC },
      });
      // The Profile was private: the requests that waited are accepted.
      expect(tx.follow.updateMany).toHaveBeenCalledWith({
        where: { followingId: 'p-1', status: 'PENDING' },
        data: { status: 'ACCEPTED' },
      });
      // Its public view said private.
      expect(mockPrismaService.profile.findMany).toHaveBeenCalledWith({
        where: { userId: 'u-1' },
        select: { username: true },
      });
    });

    it('leaves the Profile alone when neither of its two settings is sent', async () => {
      await userSettings.updateSettings('u-1', 'p-1', {} as any);

      expect(tx.userSettings.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            contentPreference: ContentRating.GENERAL,
            blurSensitiveContent: true,
            emailNotifications: true,
            isOnboarded: false,
          }),
        }),
      );
      expect(tx.profile.update).not.toHaveBeenCalled();
      expect(tx.follow.updateMany).not.toHaveBeenCalled();
    });

    it('keeps when stories stopped being saved, the first time it is turned off', async () => {
      const now = new Date('2026-11-23T10:00:00.000Z');
      vi.useFakeTimers({ now, toFake: ['Date'] });
      try {
        await userSettings.updateSettings('u-1', 'p-1', {
          saveStoriesToArchive: false,
        });
      } finally {
        vi.useRealTimers();
      }

      // Only a Profile that still saves them changes: turning it off again
      // keeps the first time, so what ended in between stays kept.
      expect(tx.profile.updateMany).toHaveBeenCalledWith({
        where: { id: 'p-1', saveStoriesToArchive: true },
        data: { saveStoriesToArchive: false, storyArchiveOffAt: now },
      });
      expect(tx.profile.update).not.toHaveBeenCalled();
    });

    it('saves stories again, and forgets when it was off', async () => {
      await userSettings.updateSettings('u-1', 'p-1', {
        saveStoriesToArchive: true,
      });

      expect(tx.profile.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: { saveStoriesToArchive: true, storyArchiveOffAt: null },
      });
      expect(tx.profile.updateMany).not.toHaveBeenCalled();
    });

    it('answers whether stories are saved, on unless the Profile turned it off', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        privacyLevel: 'PUBLIC',
        saveStoriesToArchive: false,
        user: { dateOfBirth: null },
      });
      await expect(
        userSettings.getSettings('u-1', 'p-1'),
      ).resolves.toMatchObject({
        saveStoriesToArchive: false,
      });

      mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);
      await expect(
        userSettings.getSettings('u-1', 'p-1'),
      ).resolves.toMatchObject({
        saveStoriesToArchive: true,
      });
    });

    it('answers whether others may share the Profile’s posts to their stories, on by default', async () => {
      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        privacyLevel: 'PUBLIC',
        allowStoryShares: false,
        user: { dateOfBirth: null },
      });
      await expect(
        userSettings.getSettings('u-1', 'p-1'),
      ).resolves.toMatchObject({
        allowStoryShares: false,
      });

      mockPrismaService.profile.findFirst.mockResolvedValueOnce(null);
      await expect(
        userSettings.getSettings('u-1', 'p-1'),
      ).resolves.toMatchObject({
        allowStoryShares: true,
      });
    });

    it('turns sharing to stories off for the Profile the session acts as', async () => {
      await userSettings.updateSettings('u-1', 'p-1', {
        allowStoryShares: false,
      });

      expect(tx.profile.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: { allowStoryShares: false },
      });
    });

    // A Creator or Business Profile of someone 18 or older chooses
    // whether search engines may list its public posts, on by default; any
    // other Profile does not have the choice.
    describe('posts in search engines', () => {
      const now = new Date('2026-11-29T10:00:00.000Z');
      const ofAge = new Date('1990-01-01T00:00:00.000Z');
      // Eighteen the day after.
      const minor = new Date('2008-11-30T00:00:00.000Z');
      const profileOf = (
        accountType: AccountType,
        dateOfBirth: Date | null,
        postsInSearchEngines = true,
      ) => ({
        id: 'p-1',
        privacyLevel: 'PUBLIC',
        accountType,
        postsInSearchEngines,
        user: { dateOfBirth },
      });

      beforeEach(() => {
        vi.useFakeTimers({ now, toFake: ['Date'] });
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it.each([AccountType.CREATOR, AccountType.BUSINESS])(
        'answers it for a %s Profile of someone 18 or older, on until turned off',
        async (accountType) => {
          mockPrismaService.profile.findFirst.mockResolvedValueOnce(
            profileOf(accountType, ofAge),
          );
          await expect(
            userSettings.getSettings('u-1', 'p-1'),
          ).resolves.toMatchObject({ postsInSearchEngines: true });

          mockPrismaService.profile.findFirst.mockResolvedValueOnce(
            profileOf(accountType, ofAge, false),
          );
          await expect(
            userSettings.getSettings('u-1', 'p-1'),
          ).resolves.toMatchObject({ postsInSearchEngines: false });
        },
      );

      it.each([
        ['a Personal Profile', AccountType.PERSONAL, ofAge],
        ['a Creator Profile of a minor', AccountType.CREATOR, minor],
        [
          'a Business Profile without a date of birth',
          AccountType.BUSINESS,
          null,
        ],
      ])('does not answer it for %s', async (_case, accountType, born) => {
        mockPrismaService.profile.findFirst.mockResolvedValueOnce(
          profileOf(accountType, born),
        );
        const res = await userSettings.getSettings('u-1', 'p-1');
        expect(res).not.toHaveProperty('postsInSearchEngines');
      });

      it('saves it on the Profile and retires the site map, so its posts leave it at once', async () => {
        mockPrismaService.profile.findFirst.mockResolvedValue(
          profileOf(AccountType.CREATOR, ofAge),
        );
        mockPrismaService.profile.findMany.mockResolvedValueOnce([
          { username: 'ana' },
        ]);

        await userSettings.updateSettings('u-1', 'p-1', {
          postsInSearchEngines: false,
        });

        expect(tx.profile.update).toHaveBeenCalledWith({
          where: { id: 'p-1' },
          data: { postsInSearchEngines: false },
        });
        expect(mockCacheManager.del).toHaveBeenCalledWith(
          SITEMAP_GENERATION_KEY,
        );
      });

      it('retires the site map even when its Profiles cannot be read, and still saves', async () => {
        mockPrismaService.profile.findFirst.mockResolvedValue(
          profileOf(AccountType.CREATOR, ofAge),
        );
        mockPrismaService.profile.findMany.mockRejectedValueOnce(
          new Error('connection lost'),
        );

        await userSettings.updateSettings('u-1', 'p-1', {
          postsInSearchEngines: false,
        });

        expect(tx.profile.update).toHaveBeenCalledWith({
          where: { id: 'p-1' },
          data: { postsInSearchEngines: false },
        });
        expect(mockCacheManager.del).toHaveBeenCalledWith(
          SITEMAP_GENERATION_KEY,
        );
      });

      it('saves it when the cache cannot be reached', async () => {
        mockPrismaService.profile.findFirst.mockResolvedValue(
          profileOf(AccountType.CREATOR, ofAge),
        );
        mockPrismaService.profile.findMany.mockResolvedValueOnce([]);
        mockCacheManager.del.mockRejectedValueOnce(new Error('cache down'));

        await expect(
          userSettings.updateSettings('u-1', 'p-1', {
            postsInSearchEngines: false,
          }),
        ).resolves.toBeDefined();
      });

      it.each([
        ['a Personal Profile', AccountType.PERSONAL, ofAge],
        ['a Creator Profile of a minor', AccountType.CREATOR, minor],
        [
          'a Business Profile without a date of birth',
          AccountType.BUSINESS,
          null,
        ],
      ])(
        'refuses it for %s, and saves nothing of the request',
        async (_case, accountType, born) => {
          mockPrismaService.profile.findFirst.mockResolvedValue(
            profileOf(accountType, born),
          );

          const refused = userSettings.updateSettings('u-1', 'p-1', {
            postsInSearchEngines: true,
            allowStoryShares: false,
          });

          await expect(refused).rejects.toBeInstanceOf(BadRequestException);
          await expect(refused).rejects.toMatchObject({ status: 400 });
          expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
          expect(mockCacheManager.del).not.toHaveBeenCalled();
        },
      );
    });

    it('answers who may mention, tag or message the Profile, open to all until chosen', async () => {
      await expect(
        userSettings.getSettings('u-1', 'p-1'),
      ).resolves.toMatchObject({
        mentionsFrom: 'EVERYONE',
        tagsFrom: 'EVERYONE',
        manualTagApproval: false,
        messageRequests: true,
      });

      mockPrismaService.profile.findFirst.mockResolvedValueOnce({
        id: 'p-1',
        mentionsFrom: 'FOLLOWING',
        tagsFrom: 'NOBODY',
        manualTagApproval: true,
        messageRequests: false,
        user: { dateOfBirth: null },
      });
      await expect(
        userSettings.getSettings('u-1', 'p-1'),
      ).resolves.toMatchObject({
        mentionsFrom: 'FOLLOWING',
        tagsFrom: 'NOBODY',
        manualTagApproval: true,
        messageRequests: false,
      });
    });

    it('saves who may mention, tag or message the Profile the session acts as, and only what was sent', async () => {
      await userSettings.updateSettings('u-1', 'p-1', {
        mentionsFrom: 'FOLLOWING',
        manualTagApproval: true,
        messageRequests: false,
      });

      expect(tx.profile.update).toHaveBeenCalledWith({
        where: { id: 'p-1' },
        data: {
          mentionsFrom: 'FOLLOWING',
          manualTagApproval: true,
          messageRequests: false,
        },
      });
    });

    it("refuses the settings of a Profile that is not the person's", async () => {
      mockPrismaService.profile.findFirst.mockResolvedValue(null);

      await expect(
        userSettings.updateSettings('u-1', 'p-of-someone-else', {
          privacyLevel: VisibilityDto.PUBLIC,
        }),
      ).rejects.toThrow('Profile not found');

      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('createIdentitySession', () => {
    it('creates identity session and saves session ID on user', async () => {
      mockStripeService.createIdentityVerificationSession.mockResolvedValue({
        id: 'vs_123',
        url: 'https://verify.stripe.com/vs_123',
      });
      mockPrismaService.user.update.mockResolvedValue({});

      const res = await identity.createIdentitySession(
        'u_kyc',
        'https://app.com/return',
      );

      expect(
        mockStripeService.createIdentityVerificationSession,
      ).toHaveBeenCalledWith('u_kyc', 'https://app.com/return');
      expect(mockPrismaService.user.update).toHaveBeenCalledWith({
        where: { id: 'u_kyc' },
        data: { stripeIdentitySessionId: 'vs_123' },
      });
      expect(res).toEqual({ url: 'https://verify.stripe.com/vs_123' });
    });

    it('falls back to returnUrl when session url is null', async () => {
      mockStripeService.createIdentityVerificationSession.mockResolvedValue({
        id: 'vs_no_url',
        url: null,
      });

      const res = await identity.createIdentitySession(
        'u_kyc2',
        'https://app.com/fallback',
      );
      expect(res.url).toBe('https://app.com/fallback');
    });
  });

  describe('handleIdentityWebhook and resolveIdentityUserId', () => {
    // The provider is asked for the session again, with what it verified;
    // here it answers with the session the event named, unless a test says
    // otherwise.
    // Answers queued by one test never reach the next.
    beforeEach(() =>
      mockStripeService.getIdentityVerificationSession.mockReset(),
    );
    afterEach(() =>
      mockStripeService.getIdentityVerificationSession.mockReset(),
    );

    const hook = (session: any) => {
      if (session.status === 'verified') {
        mockStripeService.getIdentityVerificationSession.mockResolvedValueOnce(
          session,
        );
      }
      return identity.handleIdentityWebhook(session);
    };

    it('reads the date of birth from the session asked again, as an event carries none', async () => {
      mockStripeService.getIdentityVerificationSession.mockResolvedValueOnce({
        id: 'vs_full',
        status: 'verified',
        metadata: { userId: 'u_full' },
        verified_outputs: { dob: { year: 1990, month: 5, day: 1 } },
      });

      await identity.handleIdentityWebhook({
        id: 'vs_full',
        status: 'verified',
        metadata: { userId: 'u_full' },
      } as any);

      expect(
        mockStripeService.getIdentityVerificationSession,
      ).toHaveBeenCalledWith('vs_full');
      expect(mockPrismaService.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'u_full' },
          data: expect.objectContaining({
            dateOfBirth: new Date(Date.UTC(1990, 4, 1)),
            dateOfBirthVerified: true,
          }),
        }),
      );
      // Its Profiles now show the identity verified.
      expect(mockPrismaService.profile.findMany).toHaveBeenCalledWith({
        where: { userId: 'u_full' },
        select: { username: true },
      });
    });

    it('keeps a date of birth it could not read from the document as not verified', async () => {
      await hook({
        id: 'vs_no_dob',
        status: 'verified',
        metadata: { userId: 'u_no_dob' },
      });

      const data = mockPrismaService.user.update.mock.calls.at(-1)?.[0].data;
      expect(data).toMatchObject({ dateOfBirthVerified: false });
      expect(data).not.toHaveProperty('dateOfBirth');
    });
    it('warns and exits early if user cannot be resolved from session', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue(null);

      await hook({
        id: 'vs_unknown',
        status: 'verified',
      } as any);

      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
    });

    it('returns null when session.id is empty and metadata.userId is absent', async () => {
      await hook({
        id: '',
        metadata: {},
        status: 'verified',
      } as any);

      expect(mockPrismaService.user.findFirst).not.toHaveBeenCalled();
      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
    });

    it('accurately decrements age when birthday has not occurred yet this calendar year', async () => {
      const birthYear = new Date().getFullYear() - 17;
      await hook({
        id: 'vs_birthday_later',
        status: 'verified',
        metadata: { userId: 'u_later' },
        verified_outputs: {
          dob: { year: birthYear, month: 12, day: 31 },
        },
      } as any);

      expect(mockPrismaService.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'u_later' },
          data: expect.objectContaining({
            identityVerifiedAt: expect.any(Date),
          }),
        }),
      );
    });

    it('resolves user from session.id lookup in database when metadata is missing', async () => {
      mockPrismaService.user.findFirst.mockResolvedValue({
        id: 'u_db_resolved',
      });

      await hook({
        id: 'vs_lookup',
        status: 'verified',
      } as any);

      expect(mockPrismaService.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'u_db_resolved' },
          data: expect.objectContaining({
            identityVerifiedAt: expect.any(Date),
          }),
        }),
      );
    });

    describe('an identity check that shows an age under 16', () => {
      const under16 = () =>
        hook({
          id: 'vs_under16',
          status: 'verified',
          metadata: { userId: 'u_child' },
          verified_outputs: {
            dob: { year: new Date().getFullYear() - 14, month: 1, day: 1 },
          },
        } as any);

      beforeEach(() => {
        mockPrismaService.user.findUnique.mockResolvedValue({
          email: 'child@example.com',
          profiles: [{ fullName: 'Kid' }],
        });
      });

      it('deactivates the account, records it for staff and tells the person how to ask for a review', async () => {
        mockPrismaService.user.updateMany.mockResolvedValue({ count: 1 });

        await under16();

        expect(mockPrismaService.user.updateMany).toHaveBeenCalledWith({
          where: { id: 'u_child', isActive: true },
          data: { isActive: false },
        });
        expect(mockPrismaService.adminAuditLog.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            targetType: 'user',
            targetId: 'u_child',
            details: expect.stringContaining('automatically'),
          }),
        });
        expect(mockEmailService.underMinimumAgeMail).toHaveBeenCalledWith(
          'child@example.com',
          'Kid',
        );
        // The email is kept with the deactivation, sent from the outbox.
        expect(mockOutboxService.enqueue).toHaveBeenCalledWith(
          mockPrismaService,
          expect.objectContaining({
            queueName: 'email-processing',
            eventName: 'send-transactional-email',
            payload: expect.objectContaining({ to: 'child@example.com' }),
            options: { jobId: 'under-minimum-age-u_child' },
          }),
        );
        expect(mockPrismaService.refreshToken.deleteMany).toHaveBeenCalledWith({
          where: { userId: 'u_child' },
        });
        // Sockets opened before are closed too.
        expect(mockEventEmitter.emit).toHaveBeenCalledWith(
          'user.session.terminate',
          expect.objectContaining({ userId: 'u_child' }),
        );
        expect(mockOutboxService.triggerImmediatePublish).toHaveBeenCalled();
      });

      it('a repeated event finds the account already inactive and sends nothing again', async () => {
        mockPrismaService.user.updateMany.mockResolvedValue({ count: 0 });

        await under16();

        expect(mockPrismaService.adminAuditLog.create).not.toHaveBeenCalled();
        expect(mockOutboxService.enqueue).not.toHaveBeenCalled();
        expect(mockEventEmitter.emit).not.toHaveBeenCalledWith(
          'user.session.terminate',
          expect.anything(),
        );
      });
    });

    it('16 and over: verifies and never touches whether the account is active', async () => {
      const birthYear = new Date().getFullYear() - 17;
      await hook({
        id: 'vs_teen',
        status: 'verified',
        metadata: { userId: 'u_teen' },
        verified_outputs: {
          dob: { year: birthYear, month: 1, day: 1 },
        },
      } as any);

      // A suspended or banned account stays as it was.
      expect(mockPrismaService.user.update).toHaveBeenCalledWith({
        where: { id: 'u_teen' },
        data: {
          identityVerifiedAt: expect.any(Date),
          dateOfBirth: expect.any(Date),
          dateOfBirthVerified: true,
        },
      });
      expect(mockPrismaService.user.updateMany).not.toHaveBeenCalled();
      expect(mockEmailService.underMinimumAgeMail).not.toHaveBeenCalled();
    });

    it('clears stripeIdentitySessionId on canceled or requires_input status', async () => {
      await hook({
        id: 'vs_canceled',
        status: 'canceled',
        metadata: { userId: 'u_cancel' },
      } as any);

      expect(mockPrismaService.user.update).toHaveBeenCalledWith({
        where: { id: 'u_cancel' },
        data: { stripeIdentitySessionId: null },
      });
    });
  });

  describe('syncIdentitySession', () => {
    it('returns no_session when user has no stored stripeIdentitySessionId', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        stripeIdentitySessionId: null,
      });

      const res = await identity.syncIdentitySession('u_nosess');
      expect(res).toEqual({ status: 'no_session' });
    });

    it('returns already_verified when user is already verified', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        stripeIdentitySessionId: 'vs_done',
        identityVerifiedAt: new Date(),
        dateOfBirthVerified: true,
      });

      const res = await identity.syncIdentitySession('u_verified');
      expect(res).toEqual({ status: 'already_verified' });
      expect(
        mockStripeService.getIdentityVerificationSession,
      ).not.toHaveBeenCalled();
    });

    it('confirms the date of birth of an identity verified before it was read from the document', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        stripeIdentitySessionId: 'vs_again',
        identityVerifiedAt: new Date('2026-06-01T00:00:00.000Z'),
        dateOfBirthVerified: false,
      });
      mockStripeService.getIdentityVerificationSession.mockResolvedValue({
        status: 'verified',
        verified_outputs: { dob: { year: 1990, month: 1, day: 15 } },
      });

      const res = await identity.syncIdentitySession('u_again');

      expect(res).toEqual({ status: 'verified' });
      expect(mockPrismaService.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'u_again' },
          data: expect.objectContaining({ dateOfBirthVerified: true }),
        }),
      );
    });

    it('syncs verified status from Stripe', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        stripeIdentitySessionId: 'vs_ver',
        identityVerifiedAt: null,
      });
      mockStripeService.getIdentityVerificationSession.mockResolvedValue({
        status: 'verified',
        verified_outputs: null,
      });

      const res = await identity.syncIdentitySession('u_sync_ver');
      expect(res).toEqual({ status: 'verified' });
      expect(mockPrismaService.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'u_sync_ver' },
          data: expect.objectContaining({
            identityVerifiedAt: expect.any(Date),
          }),
        }),
      );
    });

    it('clears session id when status is canceled or requires_input', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        stripeIdentitySessionId: 'vs_req_in',
        identityVerifiedAt: null,
      });
      mockStripeService.getIdentityVerificationSession.mockResolvedValue({
        status: 'requires_input',
      });

      const res = await identity.syncIdentitySession('u_req');
      expect(res).toEqual({ status: 'requires_input' });
      expect(mockPrismaService.user.update).toHaveBeenCalledWith({
        where: { id: 'u_req' },
        data: { stripeIdentitySessionId: null },
      });
    });

    it('returns other statuses without modifying DB', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        stripeIdentitySessionId: 'vs_proc',
        identityVerifiedAt: null,
      });
      mockStripeService.getIdentityVerificationSession.mockResolvedValue({
        status: 'processing',
      });

      const res = await identity.syncIdentitySession('u_proc');
      expect(res).toEqual({ status: 'processing' });
      expect(mockPrismaService.user.update).not.toHaveBeenCalled();
    });
  });

  describe('syncUserTier', () => {
    it('clears the cached public profile on every plan change, the badge kept or not (the colour follows the plan)', async () => {
      const profile = (verificationLevel: VerificationLevel) => ({
        id: 'p_down',
        username: 'ana',
        accountType: AccountType.CREATOR,
        verificationLevel,
        platformSubscriptions: [],
      });
      mockCacheManager.del.mockClear();

      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u_down',
        profiles: [profile(VerificationLevel.ELITE)],
      });
      await service.syncUserTier('u_down');
      expect(mockCacheManager.del).toHaveBeenCalledWith('profile:ana');

      // Premium ending while the level stays: the colour it gave must go
      // from the cached view too.
      mockCacheManager.del.mockClear();
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u_down',
        profiles: [profile(VerificationLevel.BASIC)],
      });
      await service.syncUserTier('u_down');
      expect(mockCacheManager.del).toHaveBeenCalledWith('profile:ana');
    });

    it('pauses the team of each Profile that leaves the Business plan', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u_shop',
        profiles: [
          {
            id: 'p_shop',
            username: 'shop',
            verificationLevel: VerificationLevel.BUSINESS,
            platformSubscriptions: [],
          },
        ],
      });
      mockPrismaService.profile.findUnique.mockResolvedValue({
        accountType: 'BUSINESS',
        verificationLevel: VerificationLevel.BASIC,
      });
      mockPrismaService.profileMember.updateMany.mockResolvedValue({
        count: 2,
      });

      await service.syncUserTier('u_shop');

      expect(mockPrismaService.profileMember.updateMany).toHaveBeenCalledWith({
        where: { profileId: 'p_shop', status: 'ACTIVE' },
        data: { status: 'PAUSED' },
      });
    });

    it('reads the plans that still give what they include, a renewal being tried again included', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);

      await service.syncUserTier('u_grace');

      expect(mockPrismaService.user.findUnique).toHaveBeenCalledWith({
        where: { id: 'u_grace' },
        include: {
          profiles: {
            include: {
              platformSubscriptions: {
                where: {
                  status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] },
                },
                include: { plan: true },
              },
            },
          },
        },
      });
    });

    it('returns early when user is not found', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue(null);
      await service.syncUserTier('u_none');
      expect(mockPrismaService.profile.update).not.toHaveBeenCalled();
    });

    // A Profile holding plans with these badges, as the catalog sets them.
    const holding = (
      badges: VerificationLevel[],
      verificationLevel: VerificationLevel = VerificationLevel.BASIC,
    ) =>
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u1',
        profiles: [
          {
            id: 'p1',
            accountType: AccountType.PERSONAL,
            verificationLevel,
            platformSubscriptions: badges.map((badge) => ({
              status: SubscriptionStatus.ACTIVE,
              // The name tells nothing: the badge is what the plan gives.
              plan: { name: 'Any plan', badge },
            })),
          },
        ],
      });

    it.each([
      VerificationLevel.VERIFIED,
      VerificationLevel.ELITE,
      VerificationLevel.BUSINESS,
    ])(
      'sets the %s level its plan gives, without touching the Account Type',
      async (badge) => {
        holding([badge]);

        await service.syncUserTier('u1');

        expect(mockPrismaService.profile.update).toHaveBeenCalledWith({
          where: { id: 'p1' },
          data: { verificationLevel: badge },
        });
      },
    );

    it('ranks Business above Elite, whatever order the plans come in', async () => {
      holding([VerificationLevel.BUSINESS, VerificationLevel.ELITE]);

      await service.syncUserTier('u1');

      expect(mockPrismaService.profile.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: { verificationLevel: VerificationLevel.BUSINESS },
      });
    });

    it('sets the highest level among its plans and add-ons', async () => {
      // An add-on gives no badge; Business is above Verified.
      holding([
        VerificationLevel.BASIC,
        VerificationLevel.BUSINESS,
        VerificationLevel.VERIFIED,
      ]);

      await service.syncUserTier('u1');

      expect(mockPrismaService.profile.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: { verificationLevel: VerificationLevel.BUSINESS },
      });
    });

    it('does not update profile if verificationLevel already matches', async () => {
      holding([VerificationLevel.BUSINESS], VerificationLevel.BUSINESS);

      await service.syncUserTier('u1');
      expect(mockPrismaService.profile.update).not.toHaveBeenCalled();
    });

    it('downgrades verification to BASIC without plans and keeps a user-chosen Creator type', async () => {
      mockPrismaService.user.findUnique.mockResolvedValue({
        id: 'u_downgrade',
        profiles: [
          {
            id: 'p_down',
            accountType: AccountType.CREATOR,
            verificationLevel: VerificationLevel.ELITE,
            platformSubscriptions: [],
          },
        ],
      });

      await service.syncUserTier('u_downgrade');

      expect(mockPrismaService.profile.update).toHaveBeenCalledWith({
        where: { id: 'p_down' },
        data: { verificationLevel: VerificationLevel.BASIC },
      });
    });
  });
});
