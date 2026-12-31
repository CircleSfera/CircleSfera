import { Inject, Injectable } from '@nestjs/common';
import { NOTHING_WAS_OWED } from '../common/payments/refund-errors.js';
import { CryptoService } from '../common/services/crypto.service.js';
import { openNumbers } from '../company-verification/company-numbers.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { legalNoticeSeenFields } from './legal-notice-seen.js';

// Gathers everything CircleSfera holds about a person, for the copy they ask for.
@Injectable()
export class AccountDataService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CryptoService) private readonly crypto: CryptoService,
  ) {}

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
}
