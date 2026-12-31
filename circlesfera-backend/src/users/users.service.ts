import {
  LEGAL_NOTICES,
  type SuggestionReason,
  type UserSessionTerminateEvent,
} from '@circlesfera/shared';
import { InjectQueue } from '@nestjs/bullmq';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  AdminAction,
  ContentRating,
  type Locale,
  type Prisma,
  VerificationLevel,
  Visibility,
} from '@prisma/client';
import type { Queue } from 'bullmq';
import type { Cache } from 'cache-manager';
import type Stripe from 'stripe';
import { deleteRefreshTokens } from '../auth/refresh-token-deletion.js';
import { stopResetsAsLeaving } from '../auth/two-factor/second-step-reset-rules.js';
import {
  type AdminNotice,
  announceAdminNotices,
  ensureGroupAdmin,
} from '../chat/services/group-admin-succession.service.js';
import { keepAdConsentProof } from '../common/ads/ad-consent-proof.js';
import { endAdCampaignsOf } from '../common/ads/ad-refund.js';
import { ENTITLED_STATUSES } from '../common/constants/plan-features.constants.js';
import { QUEUE_NAMES } from '../common/constants/queue-policy.constants.js';
import { endPromotionsOf } from '../common/payments/ended-promotions.js';
import { NOTHING_WAS_OWED } from '../common/payments/refund-errors.js';
import { setProfilePrivacy } from '../common/policies/profile-privacy.policy.js';
import { notSetAsideProfileWhere } from '../common/policies/set-aside.policy.js';
import { isTestViewer } from '../common/policies/test-account.policy.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { openNumbers } from '../company-verification/company-numbers.js';
import { endCompanyVerificationsOf } from '../company-verification/company-retention.js';
import { EmailService } from '../email/email.service.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  forgetCachedProfiles,
  forgetCachedProfilesOf,
} from '../profiles/profile-cache.js';
import { offersPostsInSearchEngines } from '../seo/search-engine-posts.js';
import { SITEMAP_GENERATION_KEY } from '../seo/sitemap-cache.js';
import { StripeService } from '../stripe/stripe.service.js';
import { followTeamPlan } from '../team/team-plan.js';
import { UploadsService } from '../uploads/uploads.service.js';
import { UpdateSettingsDto } from './dto/update-settings.dto.js';
import { legalNoticeSeenFields } from './legal-notice-seen.js';

// The push switches of a Profile: the pause and the five groups.
const PROFILE_PUSH_SELECT = {
  pushNotifications: true,
  pushLikes: true,
  pushComments: true,
  pushFollows: true,
  pushMessages: true,
  pushLive: true,
} as const satisfies Prisma.ProfileSelect;

const PROFILE_PUSH_FIELDS = Object.keys(
  PROFILE_PUSH_SELECT,
) as (keyof typeof PROFILE_PUSH_SELECT)[];

// What says whether a Profile is offered the choice of posts in search
// engines (offersPostsInSearchEngines), and that choice.
const SEARCH_ENGINE_SETTING_SELECT = {
  accountType: true,
  postsInSearchEngines: true,
  user: { select: { dateOfBirth: true } },
} as const satisfies Prisma.ProfileSelect;

// Service for user management: follow suggestions, banning, and unbanning.
// Files of an erased account deleted by one job.
const ERASE_FILES_PER_JOB = 500;

// The badge levels, lowest first: a Profile shows the highest its plans give.
const BADGE_RANK: readonly VerificationLevel[] = [
  VerificationLevel.BASIC,
  VerificationLevel.VERIFIED,
  VerificationLevel.ELITE,
  VerificationLevel.BUSINESS,
];

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StripeService) private readonly stripeService: StripeService,
    @InjectQueue('users-processing') private readonly usersQueue: Queue,
    @Inject(OutboxService) private readonly outboxService: OutboxService,
    @Inject(EventEmitter2) private readonly eventEmitter: EventEmitter2,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    @Inject(CryptoService) private readonly crypto: CryptoService,
    @Inject(EmailService) private readonly emailService: EmailService,
    @Inject(UploadsService) private readonly uploads: UploadsService,
  ) {}

  // Get follow suggestions for a user. Excludes already-followed, pending,
  // And blocked users, then ranks by follower count.
  // Param userId: The current user's ID
  // Param limit: Maximum suggestions to return (default 10)
  async getSuggestions(userId: string, limit = 10) {
    // 1. Fetch popular profiles using a single optimized query with relational filters (NOT EXISTS in SQL)
    // We get profiles, excluding the current user's profiles
    const userProfiles = await this.prisma.profile.findMany({
      where: { userId },
      select: { id: true },
    });
    const profileIds = userProfiles.map((p) => p.id);
    // A Test Account is suggested only Test Accounts, and a real account
    // only real ones.
    const viewer = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isTestAccount: true },
    });

    const suggestions = await this.prisma.profile.findMany({
      where: {
        userId: { not: userId }, // Exclude self
        // Only people whose account is open, of the viewer's audience.
        user: {
          isActive: true,
          deactivatedAt: null,
          deletedAt: null,
          isRootBanned: false,
          isTestAccount: isTestViewer(viewer),
        },
        // A banned or suspended Profile is suggested to nobody.
        isAccountBanned: false,
        OR: [{ suspendedUntil: null }, { suspendedUntil: { lt: new Date() } }],
        // Exclude profiles already followed or with pending requests by any of the user's profiles
        followers: {
          none: { followerId: { in: profileIds } },
        },
        // Never suggest a Profile in a block relation, either way.
        blocking: { none: { blockedId: { in: profileIds } } },
        blockedBy: { none: { blockerId: { in: profileIds } } },
        // Nor one any of them muted or asked not to see.
        ...notSetAsideProfileWhere(profileIds),
      },
      take: limit,
      orderBy: {
        followers: {
          _count: 'desc',
        },
      },
      include: {
        user: {
          select: { id: true },
        },
        _count: {
          select: {
            followers: true,
          },
        },
      },
    });

    // Remap to cleaner structure
    return suggestions.map((profile) => ({
      id: profile.id,
      profileId: profile.id,
      username: profile.username,
      fullName: profile.fullName,
      avatar: profile.avatar,
      bio: profile.bio,
      verificationLevel: profile.verificationLevel,
      followersCount: profile._count.followers,
      // The one ranking above, said as it is: the app words it.
      reason: 'MOST_FOLLOWED' satisfies SuggestionReason,
    }));
  }

  // GDPR: Gathers all user-related data for export.
  // Param userId: The user ID to export
  async exportUserData(userId: string) {
    const [account, relations, held, payments] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          createdAt: true,
          updatedAt: true,
          isActive: true,
          role: true,
          dateOfBirth: true,
          identityVerifiedAt: true,
          legalNoticeSeenVersion: true,
          signupCountry: true,
          signupIp: true,
          lastIp: true,
          botLabeledAt: true,
          deviceSignals: {
            select: {
              firstSeenAt: true,
              lastSeenAt: true,
            },
          },
          // Every way the person signs in: the email and since when. Never
          // a password, a token or a second-step secret.
          signIns: {
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: {
              email: true,
              emailVerified: true,
              isTwoFactorEnabled: true,
              passwordResetByEmailAt: true,
              createdAt: true,
              profiles: { select: { username: true } },
              // Only how many recovery codes are left.
              _count: {
                select: { recoveryCodes: { where: { usedAt: null } } },
              },
              // That staff started to take its second step off, what they
              // checked and wrote about it, and how it ended. Never the link.
              secondStepResets: {
                orderBy: { createdAt: 'asc' },
                select: {
                  state: true,
                  checks: true,
                  note: true,
                  removesPasskeys: true,
                  afterObjection: true,
                  createdAt: true,
                  confirmedAt: true,
                  endsAt: true,
                  endedAt: true,
                  endedBy: true,
                },
              },
            },
          },
          // What the person did on Business Profiles of others or their own,
          // as a team member or owner.
          profileActivities: {
            orderBy: { createdAt: 'asc' },
            select: {
              action: true,
              targetId: true,
              createdAt: true,
              profile: { select: { username: true } },
            },
          },
          // The topics the person chose for their ads.
          adInterests: {
            select: { topics: true, createdAt: true, updatedAt: true },
          },
        },
      }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: {
          profiles: {
            include: {
              posts: {
                // What each post is about, inferred for ads, is
                // data about the person too, as is why moderation acted on it:
                // left out of every other read, never out of their copy.
                omit: { topic: false, moderationNote: false },
                include: {
                  media: true,
                  _count: { select: { likes: true, comments: true } },
                },
              },
              stories: {
                select: {
                  id: true,
                  url: true,
                  mediaType: true,
                  createdAt: true,
                  expiresAt: true,
                  isCloseFriendsOnly: true,
                  moderationNote: true,
                },
              },
              likes: {
                select: { id: true, postId: true, createdAt: true },
              },
              notifications: {
                select: {
                  id: true,
                  type: true,
                  content: true,
                  read: true,
                  createdAt: true,
                  postId: true,
                  storyId: true,
                },
              },
              collections: {
                select: {
                  id: true,
                  name: true,
                  description: true,
                  coverUrl: true,
                  createdAt: true,
                  updatedAt: true,
                },
              },
              followers: {
                include: {
                  follower: {
                    select: { username: true },
                  },
                },
              },
              following: {
                include: {
                  following: {
                    select: { username: true },
                  },
                },
              },
              // The Profiles it chose as Favorites; who chose it is theirs.
              favorites: {
                orderBy: { createdAt: 'asc' },
                select: {
                  createdAt: true,
                  favorite: { select: { username: true } },
                },
              },
              // The posts it was invited to author too, and its answer.
              collaborations: {
                orderBy: { invitedAt: 'asc' },
                select: {
                  postId: true,
                  status: true,
                  invitedAt: true,
                  respondedAt: true,
                },
              },
              comments: { omit: { moderationNote: false } },
              bookmarks: { include: { post: { select: { caption: true } } } },
              messages: {
                select: {
                  id: true,
                  conversationId: true,
                  // A notice from the app that names this Profile (it
                  // became admin of a group) is told apart from what it wrote.
                  kind: true,
                  content: true,
                  url: true,
                  mediaType: true,
                  voiceUrl: true,
                  postId: true,
                  storyId: true,
                  createdAt: true,
                  updatedAt: true,
                  isEdited: true,
                  isDeleted: true,
                  expiresAt: true,
                },
              },
              reports: true,
              // The lives the Profile was the host of, with their recordings,
              // and those it was a guest in.
              liveStreams: {
                orderBy: { startedAt: 'asc' },
                select: {
                  title: true,
                  audience: true,
                  startedAt: true,
                  endedAt: true,
                  recordingStatus: true,
                  recordingDurationMs: true,
                  replayUrl: true,
                  publishedAt: true,
                  endedByStaff: true,
                },
              },
              liveGuestPlaces: {
                orderBy: { invitedAt: 'asc' },
                select: {
                  status: true,
                  invitedAt: true,
                  joinedAt: true,
                  endedAt: true,
                  // Whether they were told of the recording, and so recorded.
                  toldRecorded: true,
                  wasOnAir: true,
                  stream: {
                    select: {
                      title: true,
                      startedAt: true,
                      host: { select: { username: true } },
                    },
                  },
                },
              },
              // The lives the Profile scheduled, and those it asked to be
              // reminded of.
              scheduledLives: {
                orderBy: { startsAt: 'asc' },
                select: {
                  title: true,
                  audience: true,
                  startsAt: true,
                  status: true,
                  createdAt: true,
                },
              },
              scheduledLiveReminders: {
                orderBy: { createdAt: 'asc' },
                select: {
                  createdAt: true,
                  soonNotifiedAt: true,
                  scheduledLive: {
                    select: {
                      title: true,
                      startsAt: true,
                      host: { select: { username: true } },
                    },
                  },
                },
              },
            },
          },
          settings: true,
          appeals: true,
          sentTransactions: {
            select: {
              id: true,
              type: true,
              amount: true,
              currency: true,
              status: true,
              createdAt: true,
            },
          },
        },
      }),
      this.heldAboutTheAccount(userId),
      this.paymentsOfTheAccount(userId),
    ]);

    if (!account || !relations) throw new Error('User not found');

    // Explicit allowlist — scalars from `account` select; never dump secrets/hashes.
    // Messages are decrypted: the person receives what they wrote.
    const safeData = {
      id: account.id,
      email: account.email,
      createdAt: account.createdAt,
      updatedAt: account.updatedAt,
      isActive: account.isActive,
      role: account.role,
      dateOfBirth: account.dateOfBirth,
      identityVerifiedAt: account.identityVerifiedAt,
      // The version of the Privacy Policy and the Terms the person was last
      // told about in the app, and the notice as recorded (with its
      // revision), as the API says them everywhere (legal-notice-seen.ts).
      ...legalNoticeSeenFields(account.legalNoticeSeenVersion),
      // As the account's: that of its first sign-in.
      emailVerified: account.signIns?.[0]?.emailVerified ?? null,
      signIns: (account.signIns ?? []).map((signIn) => ({
        email: signIn.email,
        emailVerified: signIn.emailVerified,
        twoFactorEnabled: signIn.isTwoFactorEnabled,
        recoveryCodesLeft: signIn._count.recoveryCodes,
        twoFactorResets: signIn.secondStepResets,
        lastResetByEmailAt: signIn.passwordResetByEmailAt,
        createdAt: signIn.createdAt,
        profiles: signIn.profiles.map((profile) => profile.username),
      })),
      teamActivity: (account.profileActivities ?? []).map((activity) => ({
        action: activity.action,
        on: activity.profile.username,
        targetId: activity.targetId,
        at: activity.createdAt,
      })),
      // None chosen is an empty list, never a missing key.
      adInterests: account.adInterests ?? {
        topics: [],
        createdAt: null,
        updatedAt: null,
      },
      signupCountry: account.signupCountry,
      signupIp: account.signupIp,
      lastIp: account.lastIp,
      botLabeledAt: account.botLabeledAt,
      network: {
        note: 'IP addresses are kept for 90 days for security and abuse prevention; after that only a keyed hash is kept. They are included here for transparency.',
        signupIp: account.signupIp,
        lastIp: account.lastIp,
        signupCountry: account.signupCountry,
      },
      devices: {
        note: 'Device fingerprints are stored as hashes only; hashes are not exported.',
        count: account.deviceSignals.length,
        items: account.deviceSignals.map((d) => ({
          firstSeenAt: d.firstSeenAt,
          lastSeenAt: d.lastSeenAt,
        })),
      },
      profiles: relations.profiles.map((p) => ({
        ...p,
        messages: p.messages.map((m) => ({
          ...m,
          content: m.content ? this.crypto.decrypt(m.content) : m.content,
        })),
        // The recording of a live ended by staff is kept for their review, and
        // is offered to nobody.
        liveStreams: p.liveStreams?.map((live) =>
          live.endedByStaff ? { ...live, replayUrl: null } : live,
        ),
      })),
      settings: relations.settings,
      appeals: relations.appeals,
      reportsFiled: undefined, // removed because reports are on profiles
      sentTransactions: relations.sentTransactions,
      payments,
      ...held,
    };

    return safeData as Record<string, unknown>;
  }

  /**
   * What the person paid to promote and to advertise, with the terms they
   * accepted for it, and the disputes of what they paid.
   * The provider's own records of the account are read there.
   */
  private async paymentsOfTheAccount(userId: string) {
    const [promotions, adPayments, disputes] = await Promise.all([
      this.prisma.promotion.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          targetType: true,
          targetId: true,
          budgetCents: true,
          dailyBudgetCents: true,
          currency: true,
          status: true,
          countries: true,
          languages: true,
          startDate: true,
          endDate: true,
          reach: true,
          clicks: true,
          chargedAt: true,
          refundedAt: true,
          refundSkippedReason: true,
          disputedAt: true,
          rejectionRule: true,
          rejectionReason: true,
          rejectionOverturnedAt: true,
          reviewedAt: true,
          createdAt: true,
        },
      }),
      this.prisma.adCampaignPayment.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          status: true,
          budgetCents: true,
          budgetRaises: true,
          vatCents: true,
          totalCents: true,
          currency: true,
          termsVersion: true,
          termsAcceptedAt: true,
          billingCountry: true,
          billingPostalCode: true,
          paidAt: true,
          refundedCents: true,
          createdAt: true,
          campaign: { select: { name: true } },
        },
      }),
      this.prisma.paymentDispute.findMany({
        where: { userId },
        orderBy: { openedAt: 'asc' },
        select: {
          amountCents: true,
          currency: true,
          reason: true,
          status: true,
          openedAt: true,
          closedAt: true,
        },
      }),
    ]);
    return {
      promotions: promotions.map(({ refundSkippedReason, ...promotion }) => ({
        ...promotion,
        // Settled by staff with nothing to give back, there was no refund.
        refundedAt:
          refundSkippedReason === NOTHING_WAS_OWED
            ? null
            : promotion.refundedAt,
      })),
      adPayments,
      disputes,
    };
  }

  // The rest of what is kept about the person, for the export: warnings and
  // strikes, spam review cases, searches, what they viewed and did, support
  // requests, plans, company verifications (of their documents, the
  // name and the day, never the content), experiments, the notes staff wrote about them, their answers about ads,
  // the ads they were shown, the advertisers they hid and the advertising
  // campaigns they wrote. Who on the staff wrote or
  // decided is not included.
  private async heldAboutTheAccount(userId: string) {
    const byProfile = { profile: { userId } };
    const [
      strikes,
      riskCases,
      searches,
      interactions,
      postViews,
      storyViews,
      supportRequests,
      plans,
      companyVerifications,
      experiments,
      staffNotes,
      webPushDevices,
      appPushDevices,
      adConsents,
      adContextObjection,
      hiddenAdvertisers,
      adAccessWithdrawals,
      adRetention,
      adsShown,
      promotionsShown,
      adCampaigns,
    ] = await Promise.all([
      this.prisma.profileStrike.findMany({
        where: byProfile,
        orderBy: { createdAt: 'asc' },
        select: {
          profileId: true,
          kind: true,
          reason: true,
          consequence: true,
          reportId: true,
          createdAt: true,
          expiresAt: true,
          revokedAt: true,
        },
      }),
      this.prisma.riskCase.findMany({
        where: byProfile,
        orderBy: { createdAt: 'asc' },
        select: {
          profileId: true,
          score: true,
          status: true,
          restrictedAt: true,
          restrictedUntil: true,
          decision: true,
          reviewedAt: true,
          createdAt: true,
        },
      }),
      this.prisma.searchHistory.findMany({
        where: byProfile,
        orderBy: { createdAt: 'asc' },
        select: { profileId: true, query: true, createdAt: true },
      }),
      this.prisma.interactionEvent.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          eventType: true,
          targetType: true,
          targetId: true,
          dwellTime: true,
          createdAt: true,
        },
      }),
      this.prisma.postView.findMany({
        where: { viewer: { userId } },
        orderBy: { createdAt: 'asc' },
        select: { viewerId: true, postId: true, createdAt: true },
      }),
      this.prisma.storyView.findMany({
        where: { viewer: { userId } },
        orderBy: { createdAt: 'asc' },
        select: { viewerId: true, storyId: true, createdAt: true },
      }),
      this.prisma.supportTicket.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          reference: true,
          email: true,
          subject: true,
          message: true,
          category: true,
          status: true,
          createdAt: true,
          resolvedAt: true,
          messages: {
            orderBy: { createdAt: 'asc' },
            select: {
              authorKind: true,
              visibility: true,
              body: true,
              createdAt: true,
            },
          },
          rating: { select: { score: true, comment: true, createdAt: true } },
        },
      }),
      this.prisma.platformSubscription.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          profileId: true,
          status: true,
          currentPeriodStart: true,
          currentPeriodEnd: true,
          cancelAtPeriodEnd: true,
          createdAt: true,
          plan: { select: { name: true } },
        },
      }),
      this.prisma.companyVerification.findMany({
        where: byProfile,
        orderBy: { createdAt: 'asc' },
        select: {
          profileId: true,
          status: true,
          kind: true,
          legalName: true,
          country: true,
          taxId: true,
          registrationNumber: true,
          registryDocumentIssuedOn: true,
          domain: true,
          viesValid: true,
          viesName: true,
          domainProof: true,
          emailAddress: true,
          submittedAt: true,
          decidedAt: true,
          rejectionReason: true,
          rejectionNote: true,
          withdrawnAt: true,
          endedAt: true,
          createdAt: true,
          documents: {
            select: { fileName: true, contentType: true, createdAt: true },
            orderBy: { createdAt: 'asc' },
          },
        },
      }),
      this.prisma.userExperiment.findMany({
        where: { userId },
        select: { experimentKey: true, variant: true, createdAt: true },
      }),
      this.prisma.staffNote.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: { body: true, createdAt: true },
      }),
      // Devices that receive push: when each was added, never the keys or
      // tokens, which would let anyone send to them.
      this.prisma.pushSubscription.findMany({
        where: { userId },
        select: { createdAt: true },
      }),
      this.prisma.nativePushToken.findMany({
        where: { userId },
        select: { platform: true, createdAt: true, lastSeenAt: true },
      }),
      // Every answer to how ads are chosen: the choice, when, and
      // which texts were shown in which language.
      this.prisma.adConsent.findMany({
        where: { userId },
        orderBy: { seq: 'asc' },
        select: {
          choice: true,
          textVersion: true,
          locale: true,
          source: true,
          createdAt: true,
        },
      }),
      // Since when they object to ads chosen by context, if they do.
      this.prisma.adContextObjection.findUnique({
        where: { userId },
        select: { createdAt: true },
      }),
      // The advertisers they asked not to see.
      this.prisma.hiddenAdvertiser.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true, profile: { select: { username: true } } },
      }),
      // Each time staff took their access to advertising, and why.
      this.prisma.adAccessWithdrawal.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: {
          reason: true,
          explanation: true,
          createdAt: true,
          restoredAt: true,
        },
      }),
      // Their group in the test on whether ads make people leave.
      this.prisma.adRetention.findUnique({
        where: { userId },
        select: { withheld: true, startedOn: true, cameBack: true },
      }),
      // The ads and the promoted posts they were given, how often they saw
      // each on a day and whether they opened it: what is still kept.
      this.prisma.adImpression.findMany({
        where: { userId },
        orderBy: [{ day: 'asc' }, { adId: 'asc' }],
        select: {
          adId: true,
          day: true,
          placement: true,
          views: true,
          clicked: true,
          ad: {
            select: {
              adSet: {
                select: {
                  campaign: {
                    select: { profile: { select: { username: true } } },
                  },
                },
              },
            },
          },
        },
      }),
      this.prisma.promotionView.findMany({
        where: { userId },
        orderBy: [{ day: 'asc' }, { promotionId: 'asc' }],
        select: {
          promotionId: true,
          day: true,
          views: true,
          clicked: true,
          promotion: { select: { targetType: true, targetId: true } },
        },
      }),
      // The advertising campaigns of the person's Profiles, with everything
      // they wrote in them.
      this.prisma.adCampaign.findMany({
        where: byProfile,
        orderBy: { createdAt: 'asc' },
        select: {
          profileId: true,
          name: true,
          objective: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          adSets: {
            orderBy: { createdAt: 'asc' },
            select: {
              name: true,
              budgetType: true,
              budgetCents: true,
              notChargedCents: true,
              startsOn: true,
              endsOn: true,
              countries: true,
              languages: true,
              topics: true,
              placements: true,
              createdAt: true,
              updatedAt: true,
              ads: {
                orderBy: { createdAt: 'asc' },
                select: {
                  name: true,
                  postId: true,
                  destinationUrl: true,
                  payerName: true,
                  political: true,
                  politicalDeclaredAt: true,
                  reviewStatus: true,
                  submittedAt: true,
                  reviewedAt: true,
                  rejectionRule: true,
                  rejectionReason: true,
                  createdAt: true,
                  updatedAt: true,
                },
              },
            },
          },
        },
      }),
    ]);
    return {
      warningsAndStrikes: strikes,
      spamReviewCases: riskCases,
      searchHistory: searches,
      activity: { interactions, postViews, storyViews },
      supportRequests,
      platformPlans: plans,
      // The person's own numbers, in full: stored encrypted, theirs to have.
      companyVerifications: companyVerifications.map((application) =>
        openNumbers(this.crypto, application),
      ),
      experiments,
      staffNotes,
      pushDevices: { browsers: webPushDevices, apps: appPushDevices },
      adConsents,
      adContextObjection,
      hiddenAdvertisers: hiddenAdvertisers.map(({ createdAt, profile }) => ({
        advertiser: profile.username,
        hiddenAt: createdAt,
      })),
      adAccessWithdrawals,
      adRetentionTest: adRetention,
      adsShown: adsShown.map(({ ad, ...shown }) => ({
        ...shown,
        advertiser: ad.adSet.campaign.profile.username,
      })),
      promotionsShown: promotionsShown.map(({ promotion, ...shown }) => ({
        ...shown,
        ...promotion,
      })),
      adCampaigns,
    };
  }

  // Atomically deletes a user scheduled for deletion, guarding against concurrent restoration.
  // Returns true if the account was deleted, false if the account was restored or cancelled concurrently.
  async deleteScheduledUser(userId: string): Promise<boolean> {
    // The groups that get a new admin are told once the erasure commits.
    const notices: AdminNotice[] = [];
    const erased = await this.prisma.$transaction(async (tx) => {
      // Every file its Profiles uploaded, read before the cascade leaves
      // their records without an owner. Files of other people that
      // its rows name are not among them.
      const files = await tx.storedFile.findMany({
        where: { profile: { userId } },
        select: { key: true },
      });
      // The groups its Profiles administer: each keeps an admin.
      const administered = await tx.participant.findMany({
        where: {
          isAdmin: true,
          profile: { userId },
          conversation: { isGroup: true },
        },
        select: { conversationId: true },
      });
      const due = {
        id: userId,
        isActive: false,
        OR: [
          { scheduledDeletionAt: { not: null } },
          { deletedAt: { not: null } },
        ],
      } satisfies Prisma.UserWhereInput;
      // Changes nothing, and holds the account: it cannot be restored from
      // here on, so what follows is never done to one that stays.
      const held = await tx.user.updateMany({
        where: due,
        data: { isActive: false },
      });
      if (held.count === 0) return false;
      // Its payments outlive its campaigns: what those did not spend is
      // worked out while it still can be, and given back later.
      await endAdCampaignsOf(tx, userId);
      await endPromotionsOf(tx, userId);
      await keepAdConsentProof(tx, this.crypto, userId);
      await endCompanyVerificationsOf(tx, userId);
      await tx.user.deleteMany({ where: due });
      for (const { conversationId } of administered) {
        const notice = await ensureGroupAdmin(tx, conversationId);
        if (notice) notices.push(notice);
      }
      // Queued with the deletion itself: both happen, or neither. In batches,
      // so that one failure retries a few hundred files, not all of them.
      const keys = files.map((file) => file.key);
      for (let i = 0; i < keys.length; i += ERASE_FILES_PER_JOB) {
        await this.uploads.scheduleMediaDeletion(
          keys.slice(i, i + ERASE_FILES_PER_JOB),
          { tx },
        );
      }
      return true;
    });
    if (erased) {
      await announceAdminNotices(this.prisma, this.eventEmitter, notices);
    }
    return erased;
  }

  // Schedule user account for deletion after 30 days (GDPR grace window).
  // Atomically persists the soft-delete state and enqueues the hard-delete job
  // via OutboxService inside a single Prisma transaction, eliminating the
  // dual-write gap that could cause a missed deletion if the process crashes
  // between the DB write and the BullMQ enqueue.
  //
  // Recovery: the cleanExpiredAccounts cron re-queues any orphaned deletions
  // (scheduledDeletionAt <= now) as a fallback, ensuring no deletion is lost.
  //
  // Param userId: The user ID
  // Returns The scheduled hard-deletion date
  async scheduleDeletion(userId: string) {
    const scheduledDeletionAt = new Date();
    scheduledDeletionAt.setDate(scheduledDeletionAt.getDate() + 30);
    await this.markForErasure(userId, scheduledDeletionAt, {
      delay: 30 * 24 * 60 * 60 * 1000,
      jobId: `delete-${userId}`,
      reason: 'Account scheduled for deletion',
    });
    return scheduledDeletionAt;
  }

  // Erases an account now, through the same erasure as a scheduled one: its
  // files, its Stripe subscriptions, its domain events and the admins of the
  // groups it ran are all handled by the hard-delete job. For staff, who must
  // never delete the row directly. Its own job id, so that a deletion the
  // person already scheduled (delete-<id>, delayed) does not hold it back.
  async eraseNow(userId: string) {
    const now = new Date();
    await this.markForErasure(userId, now, {
      delay: 0,
      jobId: `delete-now-${userId}`,
      reason: 'Account deleted by staff',
    });
    return now;
  }

  // Marks the account deleted, signs it out everywhere and queues its
  // hard-delete, all in one transaction with the outbox, so a crash between
  // the write and the queue cannot lose the erasure.
  private async markForErasure(
    userId: string,
    scheduledDeletionAt: Date,
    job: { delay: number; jobId: string; reason: string },
  ) {
    await this.prisma.$transaction(async (tx) => {
      // Before the account is written, which is the order in which confirming
      // one writes them.
      await stopResetsAsLeaving(tx, userId);
      await tx.user.update({
        where: { id: userId },
        data: {
          isActive: false,
          deletedAt: new Date(),
          scheduledDeletionAt,
        } satisfies Prisma.UserUpdateInput,
      });

      await deleteRefreshTokens(this.prisma, { userId }, tx);

      // Enqueue hard-delete job atomically with the DB state change.
      // The OutboxService sweeper guarantees delivery even after a crash.
      await this.outboxService.enqueue(tx, {
        queueName: 'users-processing',
        eventName: 'hard-delete-user',
        payload: { userId },
        options: {
          delay: job.delay,
          jobId: job.jobId,
          removeOnComplete: true,
          removeOnFail: false,
        },
      });
    });

    const deleteEvent: UserSessionTerminateEvent['payload'] = {
      userId,
      reason: job.reason,
    };
    this.eventEmitter.emit('user.session.terminate', deleteEvent);
    // Its Profiles no longer show an active account.
    await forgetCachedProfilesOf(this.prisma, this.cacheManager, { userId });

    // Trigger immediate outbox publish for sub-second delivery after commit.
    this.outboxService.triggerImmediatePublish();
  }

  // Cancel a pending scheduled deletion within the grace window.
  // Param userId: The user ID
  async cancelScheduledDeletion(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new Error('User not found');
    if (!user.scheduledDeletionAt) {
      throw new Error('No scheduled deletion to cancel');
    }
    if (user.scheduledDeletionAt <= new Date()) {
      throw new Error('Deletion grace window has expired');
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        isActive: true,
        deletedAt: null,
        scheduledDeletionAt: null,
      } satisfies Prisma.UserUpdateInput,
    });
    // Its Profiles show the account active again.
    await forgetCachedProfilesOf(this.prisma, this.cacheManager, { userId });

    try {
      const job = await this.usersQueue.getJob(`delete-${userId}`);
      if (job) await job.remove();
    } catch {
      // Job may already have been consumed; cron purge still respects scheduledDeletionAt.
    }

    return {
      success: true,
      message: 'Account restoration scheduled deletion cancelled',
    };
  }

  // Get user settings, creating defaults if not exists.
  // Param userId: The user ID
  // The private choice and the push switch are those of the Profile the
  // session acts as; the rest belongs to the person.
  async getSettings(userId: string, profileId: string) {
    let settings = await this.prisma.userSettings.findUnique({
      where: { userId },
    });

    if (!settings) {
      settings = await this.prisma.userSettings.create({
        data: { userId },
      });
    }

    const profile = await this.prisma.profile.findFirst({
      where: { id: profileId, userId },
      select: {
        privacyLevel: true,
        saveStoriesToArchive: true,
        allowStoryShares: true,
        mentionsFrom: true,
        tagsFrom: true,
        manualTagApproval: true,
        messageRequests: true,
        ...PROFILE_PUSH_SELECT,
        ...SEARCH_ENGINE_SETTING_SELECT,
      },
    });
    return {
      ...settings,
      privacyLevel: profile?.privacyLevel ?? Visibility.PUBLIC,
      pushNotifications: profile?.pushNotifications ?? true,
      pushLikes: profile?.pushLikes ?? true,
      pushComments: profile?.pushComments ?? true,
      pushFollows: profile?.pushFollows ?? true,
      pushMessages: profile?.pushMessages ?? true,
      pushLive: profile?.pushLive ?? true,
      saveStoriesToArchive: profile?.saveStoriesToArchive ?? true,
      allowStoryShares: profile?.allowStoryShares ?? true,
      mentionsFrom: profile?.mentionsFrom ?? 'EVERYONE',
      tagsFrom: profile?.tagsFrom ?? 'EVERYONE',
      manualTagApproval: profile?.manualTagApproval ?? false,
      messageRequests: profile?.messageRequests ?? true,
      // Only a Creator or Business Profile of someone 18 or older has it:
      // for any other the field is not there.
      ...(profile &&
        offersPostsInSearchEngines(
          profile.accountType,
          profile.user.dateOfBirth,
        ) && { postsInSearchEngines: profile.postsInSearchEngines }),
    };
  }

  // Update user settings.
  // Param userId: The user ID
  // Param dto: Settings update data
  async updateSettings(
    userId: string,
    profileId: string,
    dto: UpdateSettingsDto,
  ) {
    const owned = await this.prisma.profile.findFirst({
      where: { id: profileId, userId },
      select: { id: true, ...SEARCH_ENGINE_SETTING_SELECT },
    });
    if (!owned) throw new NotFoundException('Profile not found');
    // A Profile that is not offered the setting cannot set it, and nothing
    // else of the request is saved.
    if (
      dto.postsInSearchEngines !== undefined &&
      !offersPostsInSearchEngines(owned.accountType, owned.user.dateOfBirth)
    ) {
      throw new BadRequestException(
        'Only a Creator or Business Profile of someone 18 or older can choose whether its posts appear in search engines',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      // What belongs to the person.
      await tx.userSettings.upsert({
        where: { userId },
        update: {
          contentPreference: dto.contentPreference as ContentRating,
          blurSensitiveContent: dto.blurSensitiveContent,
          emailNotifications: dto.emailNotifications,
          newsletter: dto.newsletter,
          ...(dto.country !== undefined && { country: dto.country }),
          ...(dto.isOnboarded !== undefined && {
            isOnboarded: dto.isOnboarded,
          }),
        },
        create: {
          userId,
          contentPreference:
            (dto.contentPreference as ContentRating) || ContentRating.GENERAL,
          blurSensitiveContent: dto.blurSensitiveContent ?? true,
          emailNotifications: dto.emailNotifications ?? true,
          newsletter: dto.newsletter ?? true,
          country: dto.country ?? null,
          isOnboarded: dto.isOnboarded ?? false,
        },
      });
      // What belongs to the Profile the session acts as.
      const push: Prisma.ProfileUpdateInput = {};
      for (const field of PROFILE_PUSH_FIELDS) {
        if (dto[field] !== undefined) push[field] = dto[field];
      }
      if (Object.keys(push).length > 0) {
        await tx.profile.update({ where: { id: profileId }, data: push });
      }
      // Turned off, it keeps when: only the stories that end from then on
      // are erased. Turning it off again keeps the first time.
      if (dto.saveStoriesToArchive === false) {
        await tx.profile.updateMany({
          where: { id: profileId, saveStoriesToArchive: true },
          data: { saveStoriesToArchive: false, storyArchiveOffAt: new Date() },
        });
      } else if (dto.saveStoriesToArchive === true) {
        await tx.profile.update({
          where: { id: profileId },
          data: { saveStoriesToArchive: true, storyArchiveOffAt: null },
        });
      }
      if (dto.allowStoryShares !== undefined) {
        await tx.profile.update({
          where: { id: profileId },
          data: { allowStoryShares: dto.allowStoryShares },
        });
      }
      if (dto.postsInSearchEngines !== undefined) {
        await tx.profile.update({
          where: { id: profileId },
          data: { postsInSearchEngines: dto.postsInSearchEngines },
        });
      }
      // Who may mention, tag or message this Profile.
      const interactions = {
        ...(dto.mentionsFrom !== undefined && {
          mentionsFrom: dto.mentionsFrom,
        }),
        ...(dto.tagsFrom !== undefined && { tagsFrom: dto.tagsFrom }),
        ...(dto.manualTagApproval !== undefined && {
          manualTagApproval: dto.manualTagApproval,
        }),
        ...(dto.messageRequests !== undefined && {
          messageRequests: dto.messageRequests,
        }),
      };
      if (Object.keys(interactions).length > 0) {
        await tx.profile.update({
          where: { id: profileId },
          data: interactions,
        });
      }
      if (dto.privacyLevel !== undefined) {
        await setProfilePrivacy(tx, profileId, dto.privacyLevel as Visibility);
      }
    });
    if (
      dto.privacyLevel !== undefined ||
      dto.postsInSearchEngines !== undefined
    ) {
      // The public view says whether the Profile is private, and the site
      // map lists its Profile and posts by both: its cached parts are
      // retired with it, so posts turned off leave the site map at once.
      await forgetCachedProfilesOf(this.prisma, this.cacheManager, { userId });
    }
    if (dto.postsInSearchEngines !== undefined) {
      // The site map's parts are retired here too, without reading the
      // Profiles first: a read that fails above must not leave posts turned
      // off in the cached site map. A cache that cannot be reached never
      // fails the write; the post's page says noindex at once anyway.
      try {
        await this.cacheManager.del(SITEMAP_GENERATION_KEY);
      } catch (error) {
        this.logger.warn(
          `Could not retire the cached site map: ${String(error)}`,
        );
      }
    }
    return this.getSettings(userId, profileId);
  }

  async updateLocale(userId: string, locale: Locale) {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { locale },
      select: { locale: true },
    });
    return { locale: user.locale };
  }

  // The person has seen the notice that the Privacy Policy and the Terms
  // changed: it is not shown again until the texts change. Saying so twice
  // changes nothing. The column is the record of which notice the person was
  // shown, so only an app that says which one it was changes it. An old app
  // bundle says nothing, and may have shown the notice of earlier texts:
  // nothing is recorded, and it shows its notice again until it is updated.
  // One that names an earlier notice never takes back a later one the person
  // saw in another app: the statement that records it checks that.
  // The answer says what is recorded as legal-notice-seen.ts does.
  // `seen` is one of LEGAL_NOTICES or nothing: MarkLegalNoticeSeenDto refuses
  // anything else.
  async markLegalNoticeSeen(userId: string, seen?: string) {
    if (seen !== undefined) {
      const later = LEGAL_NOTICES.slice(LEGAL_NOTICES.indexOf(seen) + 1);
      await this.prisma.user.updateMany({
        where: {
          id: userId,
          OR: [
            { legalNoticeSeenVersion: null },
            { legalNoticeSeenVersion: { notIn: later } },
          ],
        },
        data: { legalNoticeSeenVersion: seen },
      });
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { legalNoticeSeenVersion: true },
    });
    if (!user) throw new NotFoundException('User not found');
    return legalNoticeSeenFields(user.legalNoticeSeenVersion);
  }

  // Identity Verification

  async createIdentitySession(
    userId: string,
    returnUrl: string,
  ): Promise<{ url: string }> {
    const session = await this.stripeService.createIdentityVerificationSession(
      userId,
      returnUrl,
    );

    // Save the session ID to the user for tracking
    await this.prisma.user.update({
      where: { id: userId },
      data: { stripeIdentitySessionId: session.id },
    });

    return { url: session.url || returnUrl };
  }

  // Resolve CircleSfera user from Stripe Identity session metadata or stored session id.
  private async resolveIdentityUserId(
    session: Pick<Stripe.Identity.VerificationSession, 'id' | 'metadata'>,
  ): Promise<string | null> {
    const metaUserId = session.metadata?.userId;
    if (metaUserId) {
      return metaUserId;
    }
    if (!session.id) {
      return null;
    }
    const user = await this.prisma.user.findFirst({
      where: { stripeIdentitySessionId: session.id },
      select: { id: true },
    });
    return user?.id ?? null;
  }

  // Persist KYC success from a verified Stripe Identity session.
  // A verified identity sets the date of birth from the document. Under 16,
  // the minimum age, the account is deactivated automatically: the person is
  // told why and how to ask a person to review it, and the staff audit log
  // records it. Verifying never reactivates an account that staff or a
  // deletion request had deactivated.
  private async applyVerifiedIdentity(
    userId: string,
    session: Stripe.Identity.VerificationSession,
  ) {
    const dob = session.verified_outputs?.dob;
    let dateOfBirth: Date | null = null;
    let underMinimumAge = false;

    if (dob?.year && dob?.month && dob?.day) {
      // A calendar date, at midnight UTC as the date given at sign-up, so it
      // never moves a day with the server's time zone.
      dateOfBirth = new Date(Date.UTC(dob.year, dob.month - 1, dob.day));

      const today = new Date();
      let age = today.getUTCFullYear() - dateOfBirth.getUTCFullYear();
      const m = today.getUTCMonth() - dateOfBirth.getUTCMonth();
      if (m < 0 || (m === 0 && today.getUTCDate() < dateOfBirth.getUTCDate())) {
        age--;
      }
      underMinimumAge = age < 16;
    }

    // KYC sets identityVerifiedAt only — plan badges stay on verificationLevel.
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        identityVerifiedAt: new Date(),
        // Only a date read from the document counts as verified; without one
        // the date typed at sign-up stays, and does not let them pay.
        ...(dateOfBirth
          ? { dateOfBirth, dateOfBirthVerified: true }
          : { dateOfBirthVerified: false }),
      },
    });

    if (underMinimumAge) {
      await this.deactivateUnderMinimumAge(userId);
    }
    // Its Profiles show the identity verified, or the account closed.
    await forgetCachedProfilesOf(this.prisma, this.cacheManager, { userId });
  }

  // Closes an account whose identity check showed an age under 16. The
  // state, the audit entry and the email go together in one transaction,
  // the email through the outbox, so a failure after it never leaves the
  // person without notice; only the delivery that deactivates does it.
  private async deactivateUnderMinimumAge(userId: string) {
    const account = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        email: true,
        profiles: {
          take: 1,
          orderBy: { createdAt: 'asc' },
          select: { fullName: true },
        },
      },
    });
    const mail = account?.email
      ? await this.emailService.underMinimumAgeMail(
          account.email,
          account.profiles[0]?.fullName,
        )
      : null;

    const closed = await this.prisma.$transaction(async (tx) => {
      const result = await tx.user.updateMany({
        where: { id: userId, isActive: true },
        data: { isActive: false },
      });
      if (result.count === 0) return false;
      await tx.adminAuditLog.create({
        data: {
          action: AdminAction.BAN_USER,
          targetType: 'user',
          targetId: userId,
          details:
            'Deactivated automatically: the identity check showed an age under 16',
        },
      });
      await deleteRefreshTokens(this.prisma, { userId }, tx);
      if (mail) {
        await this.outboxService.enqueue(tx, {
          queueName: QUEUE_NAMES.EMAIL_PROCESSING,
          eventName: 'send-transactional-email',
          payload: { ...mail },
          options: { jobId: `under-minimum-age-${userId}` },
        });
      }
      return true;
    });
    if (!closed) return;

    // Sockets opened before keep their session until told.
    const event: UserSessionTerminateEvent['payload'] = {
      userId,
      reason: 'Account deactivated: under the minimum age',
    };
    this.eventEmitter.emit('user.session.terminate', event);
    this.outboxService.triggerImmediatePublish();
    this.logger.log(
      'An account was deactivated: identity check under the minimum age',
    );
  }

  async handleIdentityWebhook(session: Stripe.Identity.VerificationSession) {
    const userId = await this.resolveIdentityUserId(session);
    if (!userId) {
      console.warn(
        `Identity webhook session ${session.id ?? 'unknown'} has no resolvable user`,
      );
      return;
    }

    if (session.status === 'verified') {
      // A webhook carries no verified_outputs (it must be expanded), so the
      // session is read again with them: without it the date of birth on the
      // document would never be known.
      const full = await this.stripeService.getIdentityVerificationSession(
        session.id,
      );
      await this.applyVerifiedIdentity(userId, full);
      return;
    }

    // Incomplete / abandoned sessions: clear so the user can start a new flow
    if (session.status === 'canceled' || session.status === 'requires_input') {
      await this.prisma.user.update({
        where: { id: userId },
        data: { stripeIdentitySessionId: null },
      });
    }
  }

  async syncIdentitySession(userId: string): Promise<{ status: string }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        stripeIdentitySessionId: true,
        identityVerifiedAt: true,
        dateOfBirthVerified: true,
      },
    });

    if (!user?.stripeIdentitySessionId) {
      return { status: 'no_session' };
    }

    // Verified before the date of birth was read from the document: a new
    // session may still confirm it.
    if (user.identityVerifiedAt && user.dateOfBirthVerified) {
      return { status: 'already_verified' };
    }

    const session = await this.stripeService.getIdentityVerificationSession(
      user.stripeIdentitySessionId,
    );

    if (session.status === 'verified') {
      await this.applyVerifiedIdentity(userId, session);
      return { status: 'verified' };
    }

    if (session.status === 'canceled' || session.status === 'requires_input') {
      await this.prisma.user.update({
        where: { id: userId },
        data: { stripeIdentitySessionId: null },
      });
      return { status: session.status };
    }

    return { status: session.status };
  }

  // Derives each Profile's VerificationLevel from its active platform plans.
  // Plans sell verification and status only: Account Type is chosen by the
  // user and is never written here.
  // Param userId: The user ID
  async syncUserTier(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        profiles: {
          include: {
            // The plans that still give what they include: a renewal being
            // tried again included (ENTITLED_STATUSES).
            platformSubscriptions: {
              where: { status: { in: [...ENTITLED_STATUSES] } },
              include: { plan: true },
            },
          },
        },
      },
    });

    if (!user) return;

    for (const profile of user.profiles ?? []) {
      // The highest badge the Profile's plans give, as the plan catalog sets
      // it on each plan, never read from a plan's name. What else a plan
      // includes is read from its features, never from this level.
      const targetVerificationLevel =
        profile.platformSubscriptions.reduce<VerificationLevel>(
          (highest, sub) =>
            BADGE_RANK.indexOf(sub.plan.badge) > BADGE_RANK.indexOf(highest)
              ? sub.plan.badge
              : highest,
          VerificationLevel.BASIC,
        );

      if (profile.verificationLevel !== targetVerificationLevel) {
        await this.prisma.profile.update({
          where: { id: profile.id },
          data: { verificationLevel: targetVerificationLevel },
        });
        this.logger.log(
          `Profile ${profile.id} verification synced: ${targetVerificationLevel}`,
        );
      }
      // The public profile is cached with what the plans gave before: the
      // badge, and the colour, which can change while the badge stays
      // (Plus ending on a Profile that keeps a verified badge).
      await forgetCachedProfiles(this.cacheManager, [profile.username]);
      // The team pauses when the Business plan ends and returns with it.
      await followTeamPlan(this.prisma, profile.id);
    }
  }
}
