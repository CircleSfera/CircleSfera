import {
  ErrorCode,
  type ModerationReportFiledEvent,
} from '@circlesfera/shared';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AppealStatus, NotificationType, type Prisma } from '@prisma/client';
import { AdAccessWithdrawalsService } from '../ad-campaigns/ad-access-withdrawals.service.js';
import { AdReviewService } from '../ad-campaigns/ad-review.service.js';
import { AppException } from '../common/errors/app.exception.js';
import { assertAnotherReviewer } from '../common/policies/another-reviewer.policy.js';
import { resolvedAtOnStatusChange } from '../common/utils/resolved-at.util.js';
import {
  FIRST_PROFILE_ORDER,
  withPrimaryProfile,
} from '../common/utils/user-profile-shape.util.js';
import { EmailService } from '../email/email.service.js';
import type { AdAfterAppeal } from '../notifications/notice-copy.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProfileStrikesService } from '../strikes/profile-strikes.service.js';
import { ActionLimitsService } from '../trust/action-limits.service.js';
import { RiskDetectorService } from '../trust/risk-detector.service.js';
import { appealDeadline } from './appeal-window.js';
import { CreateAppealDto } from './dto/create-appeal.dto.js';
import { UpdateAppealDto } from './dto/update-appeal.dto.js';

// When an appealed decision was taken; see resolveOwnedTarget.
interface DecisionTime {
  recordedAt: Date | null;
  latestAt: Date | null;
}

const notWithdrawn = () =>
  AppException.NotFound(
    ErrorCode.AD_ACCESS_NOT_WITHDRAWN,
    'No withdrawal in force of yours has this id',
  );

@Injectable()
export class AppealsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(NotificationsService)
    private readonly notificationsService: NotificationsService,
    @Inject(EmailService) private readonly emailService: EmailService,
    private readonly eventEmitter: EventEmitter2,
    @Inject(ProfileStrikesService)
    private readonly strikesService: ProfileStrikesService,
    @Inject(RiskDetectorService)
    private readonly riskDetector: RiskDetectorService,
    @Inject(ActionLimitsService)
    private readonly actionLimits: ActionLimitsService,
    @Inject(AdReviewService) private readonly adReview: AdReviewService,
    @Inject(AdAccessWithdrawalsService)
    private readonly adAccess: AdAccessWithdrawalsService,
  ) {}

  // The appealed item must belong to the appellant: approving an appeal
  // restores it, so an appeal about someone else's post, strike or Profile
  // is refused. Returns the target id to store and when the decision was
  // taken: `recordedAt` when it was written down, else `latestAt`, the last
  // change of the item, never earlier than the decision but moving later.
  private async resolveOwnedTarget(
    userId: string,
    dto: CreateAppealDto,
    onlyProfileId?: string,
  ): Promise<DecisionTime & { targetId: string | undefined }> {
    const targetId = dto.targetId?.trim() || undefined;
    switch (dto.targetType) {
      case 'POST_REMOVAL': {
        if (!targetId) throw new BadRequestException('targetId is required');
        const post = await this.prisma.post.findFirst({
          where: { id: targetId, profile: { userId } },
          select: { id: true, moderatedAt: true, updatedAt: true },
        });
        if (!post) {
          throw AppException.NotFound(
            ErrorCode.POST_NOT_FOUND,
            'Post not found',
          );
        }
        return {
          targetId,
          recordedAt: post.moderatedAt,
          latestAt: post.updatedAt,
        };
      }
      case 'STRIKE': {
        if (!targetId) throw new BadRequestException('targetId is required');
        const strike = await this.prisma.profileStrike.findFirst({
          where: {
            id: targetId,
            profile: { userId },
            ...(onlyProfileId ? { profileId: onlyProfileId } : {}),
          },
          select: { id: true, createdAt: true },
        });
        if (!strike) {
          throw AppException.NotFound(
            ErrorCode.APPEAL_DECISION_NOT_FOUND,
            'Strike not found',
          );
        }
        return { targetId, recordedAt: strike.createdAt, latestAt: null };
      }
      case 'RESTRICTION': {
        if (!targetId) throw new BadRequestException('targetId is required');
        const riskCase = await this.prisma.riskCase.findFirst({
          where: { id: targetId, profile: { userId } },
          select: { id: true, restrictedAt: true, createdAt: true },
        });
        if (!riskCase) {
          throw AppException.NotFound(
            ErrorCode.APPEAL_DECISION_NOT_FOUND,
            'Restriction not found',
          );
        }
        return {
          targetId,
          recordedAt: riskCase.restrictedAt ?? riskCase.createdAt,
          latestAt: null,
        };
      }
      case 'ACCOUNT_BAN': {
        if (!targetId) {
          return {
            targetId: undefined,
            ...(await this.accountSanctionedAt(userId)),
          };
        }
        const profile = await this.prisma.profile.findFirst({
          where: { id: targetId, userId },
          select: {
            id: true,
            isAccountBanned: true,
            suspendedUntil: true,
            suspensionCause: true,
            sanctionedAt: true,
            updatedAt: true,
          },
        });
        if (!profile) {
          throw AppException.NotFound(
            ErrorCode.PROFILE_NOT_FOUND,
            'Profile not found',
          );
        }
        // A Profile paused because someone else got into it is protected,
        // not sanctioned: support gives it back, there is nothing to appeal.
        if (
          !profile.isAccountBanned &&
          profile.suspensionCause === 'COMPROMISED' &&
          profile.suspendedUntil &&
          profile.suspendedUntil > new Date()
        ) {
          throw AppException.BadRequest(
            ErrorCode.PROFILE_PAUSED_TO_PROTECT,
            'This profile is paused to protect it; contact support to get it back',
          );
        }
        return {
          targetId,
          recordedAt: profile.sanctionedAt,
          latestAt: profile.updatedAt,
        };
      }
      case 'BOT_LABEL': {
        const user = await this.prisma.user.findUnique({
          where: { id: userId },
          select: { botLabeledAt: true },
        });
        // The label is on the account: no target is stored.
        return {
          targetId: undefined,
          recordedAt: user?.botLabeledAt ?? null,
          latestAt: null,
        };
      }
      case 'PROMOTION_REJECTION': {
        if (!targetId) throw new BadRequestException('targetId is required');
        const promotion = await this.prisma.promotion.findFirst({
          where: { id: targetId, userId, status: 'REJECTED' },
          select: { id: true, reviewedAt: true, updatedAt: true },
        });
        if (!promotion) {
          throw AppException.NotFound(
            ErrorCode.PROMOTION_NOT_FOUND,
            'Promotion not found',
          );
        }
        return {
          targetId,
          recordedAt: promotion.reviewedAt,
          latestAt: promotion.updatedAt,
        };
      }
      case 'AD_REJECTION': {
        if (!targetId) throw new BadRequestException('targetId is required');
        const ad = await this.prisma.ad.findFirst({
          where: {
            id: targetId,
            reviewStatus: 'REJECTED',
            adSet: { campaign: { profile: { userId } } },
          },
          select: { reviewedAt: true, updatedAt: true },
        });
        if (!ad) {
          throw AppException.NotFound(
            ErrorCode.AD_NOT_FOUND,
            'No rejected ad of yours has this id',
          );
        }
        return { targetId, recordedAt: ad.reviewedAt, latestAt: ad.updatedAt };
      }
      case 'AD_ACCESS': {
        // A person has one in force at most, so it may be left unnamed.
        const withdrawal = await this.prisma.adAccessWithdrawal.findFirst({
          where: {
            userId,
            restoredAt: null,
            ...(targetId && { id: targetId }),
          },
          select: { id: true, createdAt: true },
        });
        if (!withdrawal) throw notWithdrawn();
        return {
          targetId: withdrawal.id,
          recordedAt: withdrawal.createdAt,
          latestAt: null,
        };
      }
      default:
        return { targetId: undefined, recordedAt: null, latestAt: null };
    }
  }

  // An appeal about the account with no Profile named: the latest ban or
  // suspension of any of its Profiles, else the last change of an account
  // that is closed by staff.
  private async accountSanctionedAt(userId: string): Promise<DecisionTime> {
    const profile = await this.prisma.profile.findFirst({
      where: {
        userId,
        OR: [{ isAccountBanned: true }, { suspendedUntil: { not: null } }],
      },
      orderBy: { sanctionedAt: { sort: 'desc', nulls: 'last' } },
      select: { sanctionedAt: true, updatedAt: true },
    });
    if (profile) {
      return { recordedAt: profile.sanctionedAt, latestAt: profile.updatedAt };
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isActive: true, isRootBanned: true, updatedAt: true },
    });
    return {
      recordedAt: null,
      latestAt:
        user && (user.isRootBanned || !user.isActive) ? user.updatedAt : null,
    };
  }

  // onlyProfileId: set for appeals filed with a login-screen appeal token,
  // which may only concern the Profile that could not sign in.
  async create(userId: string, dto: CreateAppealDto, onlyProfileId?: string) {
    const { targetId, recordedAt, latestAt } = await this.resolveOwnedTarget(
      userId,
      dto,
      onlyProfileId,
    );

    // Six months from the decision, also after a warning or strike expired.
    const decidedAt = recordedAt ?? latestAt;
    if (decidedAt) {
      const deadline = appealDeadline(decidedAt);
      if (deadline < new Date()) {
        throw AppException.BadRequest(
          ErrorCode.APPEAL_WINDOW_CLOSED,
          'The time to appeal this decision has passed',
          { deadline: deadline.toISOString() },
        );
      }
    }

    const appeal = await this.prisma.$transaction(async (tx) => {
      // Serialize appeals of one account so two concurrent requests cannot
      // both pass the check below.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
      // The nightly erasure of removed posts holds the same lock while it
      // checks for an open appeal: an appeal is either seen by it, or finds
      // the post already erased.
      if (dto.targetType === 'POST_REMOVAL' && targetId) {
        await this.lockAppealedPost(tx, targetId);
      }
      // Giving the access back holds the same lock and closes its appeals:
      // this one is either closed by it, or finds nothing left to appeal.
      if (dto.targetType === 'AD_ACCESS' && targetId) {
        const inForce = await this.adAccess.holdInForce(tx, targetId);
        if (!inForce) throw notWithdrawn();
      }
      // Each decision is appealed once, whatever the outcome; a rejected
      // appeal is not reopened. A later decision about the same item (a
      // post removed again) is a new decision, with its own appeal. Only a
      // recorded time tells decisions apart; without one, any earlier
      // appeal of the item counts.
      const earlier = await tx.appeal.findFirst({
        where: {
          userId,
          targetType: dto.targetType,
          targetId: targetId ?? null,
          ...(recordedAt ? { createdAt: { gte: recordedAt } } : {}),
        },
        select: { id: true },
      });
      if (earlier) {
        throw AppException.Conflict(
          ErrorCode.APPEAL_ALREADY_MADE,
          'This decision has already been appealed',
        );
      }
      return tx.appeal.create({
        data: {
          userId,
          targetType: dto.targetType,
          targetId,
          reason: dto.reason,
        },
      });
    });

    const reportFiledEvent: ModerationReportFiledEvent['payload'] = {
      reportId: appeal.id,
      reporterId: userId,
      targetType: dto.targetType,
      targetId: targetId || 'N/A',
      reason: `New Appeal Created: ${dto.reason}`,
    };
    this.eventEmitter.emit('moderation.report_filed', reportFiledEvent);

    return appeal;
  }

  async findMyUserAppeals(userId: string) {
    return this.prisma.appeal.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  // Admin Methods
  async findAll(page = 1, limit = 20, status?: string) {
    const skip = (page - 1) * limit;
    const where: Prisma.AppealWhereInput = {};
    if (status && Object.hasOwn(AppealStatus, status)) {
      where.status = status as AppealStatus;
    }

    const [rows, total] = await Promise.all([
      this.prisma.appeal.findMany({
        where,
        skip,
        take: limit,
        include: {
          user: {
            select: {
              id: true,
              email: true,
              isActive: true,
              profiles: {
                orderBy: FIRST_PROFILE_ORDER,
                select: {
                  username: true,
                  fullName: true,
                  avatar: true,
                  suspendedUntil: true,
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.appeal.count({ where }),
    ]);

    const data = await Promise.all(
      rows.map(async (appeal) => {
        // Facts about what is appealed, for the staff panel to say in the
        // language of the reader. `text` is only ever the person's own
        // words (the caption of a post), never a sentence written here.
        let targetPreview: {
          text?: string | null;
          moderationStatus?: string | null;
          type?: string;
          strike?: { kind: string; reason: string; consequence: string };
          restriction?: { score: number; restrictedUntil: Date | null };
          // What staff told the advertiser, as they wrote it.
          adRejection?: { rule: string; reason: string | null };
          adWithdrawal?: { reason: string; explanation: string };
        } | null = null;

        const primaryProfile = appeal.user?.profiles?.[0];

        if (appeal.targetType === 'POST_REMOVAL' && appeal.targetId) {
          const post = await this.prisma.post.findUnique({
            where: { id: appeal.targetId },
            select: {
              caption: true,
              moderationStatus: true,
              type: true,
            },
          });
          if (post) {
            targetPreview = {
              text: post.caption?.slice(0, 160) ?? null,
              moderationStatus: post.moderationStatus,
              type: post.type,
            };
          }
        } else if (appeal.targetType === 'ACCOUNT_BAN') {
          targetPreview = {
            moderationStatus: primaryProfile?.suspendedUntil
              ? 'SUSPENDED'
              : appeal.user?.isActive === false
                ? 'BANNED'
                : 'ACTIVE',
            type: 'ACCOUNT',
          };
        } else if (appeal.targetType === 'STRIKE' && appeal.targetId) {
          const strike = await this.prisma.profileStrike.findUnique({
            where: { id: appeal.targetId },
            select: {
              kind: true,
              reason: true,
              consequence: true,
              revokedAt: true,
              expiresAt: true,
            },
          });
          if (strike) {
            targetPreview = {
              strike: {
                kind: strike.kind,
                reason: strike.reason,
                consequence: strike.consequence,
              },
              moderationStatus: strike.revokedAt
                ? 'REVOKED'
                : strike.expiresAt > new Date()
                  ? 'ACTIVE'
                  : 'EXPIRED',
              type: 'STRIKE',
            };
          }
        } else if (appeal.targetType === 'RESTRICTION' && appeal.targetId) {
          const riskCase = await this.prisma.riskCase.findUnique({
            where: { id: appeal.targetId },
            select: { score: true, restrictedUntil: true, status: true },
          });
          if (riskCase) {
            targetPreview = {
              restriction: {
                score: riskCase.score,
                restrictedUntil: riskCase.restrictedUntil,
              },
              moderationStatus:
                riskCase.restrictedUntil &&
                riskCase.restrictedUntil > new Date()
                  ? 'RESTRICTED'
                  : riskCase.status,
              type: 'RESTRICTION',
            };
          }
        } else if (appeal.targetType === 'BOT_LABEL') {
          targetPreview = {
            moderationStatus: 'LABELED',
            type: 'ACCOUNT',
          };
        } else if (
          appeal.targetType === 'PROMOTION_REJECTION' &&
          appeal.targetId
        ) {
          const promotion = await this.prisma.promotion.findUnique({
            where: { id: appeal.targetId },
            select: {
              status: true,
              targetId: true,
              rejectionRule: true,
              rejectionReason: true,
            },
          });
          if (promotion) {
            const post = await this.prisma.post.findUnique({
              where: { id: promotion.targetId },
              select: { caption: true },
            });
            targetPreview = {
              text: post?.caption?.slice(0, 160) ?? null,
              moderationStatus: promotion.status,
              type: 'PROMOTION',
              ...(promotion.rejectionRule && {
                adRejection: {
                  rule: promotion.rejectionRule,
                  reason: promotion.rejectionReason,
                },
              }),
            };
          }
        } else if (appeal.targetType === 'AD_REJECTION' && appeal.targetId) {
          const ad = await this.prisma.ad.findUnique({
            where: { id: appeal.targetId },
            select: {
              reviewStatus: true,
              rejectionRule: true,
              rejectionReason: true,
              post: { select: { caption: true } },
            },
          });
          if (ad) {
            targetPreview = {
              text: ad.post?.caption?.slice(0, 160) ?? null,
              moderationStatus: ad.reviewStatus,
              type: 'AD',
              ...(ad.rejectionRule && {
                adRejection: {
                  rule: ad.rejectionRule,
                  reason: ad.rejectionReason,
                },
              }),
            };
          }
        } else if (appeal.targetType === 'AD_ACCESS' && appeal.targetId) {
          const withdrawal = await this.prisma.adAccessWithdrawal.findUnique({
            where: { id: appeal.targetId },
            select: { reason: true, explanation: true, restoredAt: true },
          });
          if (withdrawal) {
            const { reason, explanation, restoredAt } = withdrawal;
            targetPreview = {
              adWithdrawal: { reason, explanation },
              moderationStatus: restoredAt ? 'RESTORED' : 'WITHDRAWN',
              type: 'AD_ACCESS',
            };
          }
        }

        return {
          ...appeal,
          user: appeal.user ? withPrimaryProfile(appeal.user) : null,
          targetPreview,
        };
      }),
    );

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  async findOne(id: string) {
    const appeal = await this.prisma.appeal.findUnique({
      where: { id },
      include: {
        user: {
          include: { profiles: true },
        },
      },
    });
    if (!appeal) throw new NotFoundException('Appeal not found');
    return appeal;
  }

  async update(id: string, dto: UpdateAppealDto, adminId: string) {
    const appeal = await this.findOne(id);
    const isOfAds =
      appeal.targetType === 'AD_REJECTION' || appeal.targetType === 'AD_ACCESS';
    if (isOfAds) {
      // Decided once, but for one lost that staff then grant. Won, or
      // withdrawn, its rejection no longer stands: nothing is left to decide.
      if (
        dto.status === 'PENDING' ||
        (appeal.status !== 'PENDING' &&
          !(appeal.status === 'REJECTED' && dto.status === 'APPROVED'))
      ) {
        throw AppException.Conflict(
          ErrorCode.AD_REVIEW_CLOSED,
          'This appeal does not wait for this decision',
        );
      }
      const where = { id: appeal.targetId ?? '' };
      const decidedById =
        appeal.targetType === 'AD_ACCESS'
          ? (
              await this.prisma.adAccessWithdrawal.findUnique({
                where,
                select: { withdrawnById: true },
              })
            )?.withdrawnById
          : (
              await this.prisma.ad.findUnique({
                where,
                select: { reviewedById: true },
              })
            )?.reviewedById;
      await assertAnotherReviewer(this.prisma, decidedById, adminId, 'appeals');
    }

    // Profiles whose public view changes, to drop their cache afterwards.
    const affectedProfileIds: string[] = [];
    // Profiles whose protective restriction is lifted, to clear their caps.
    const liftedRestrictionIds: string[] = [];
    // An ad or a promotion whose appeal is won may have something left before
    // it is shown:
    // the person is told so.
    const ad: { next?: AdAfterAppeal } = {};
    const updatedAppeal = await this.prisma.$transaction(async (tx) => {
      const resolvedAt = resolvedAtOnStatusChange(
        dto.status,
        appeal.resolvedAt,
        ['APPROVED', 'REJECTED'],
        'PENDING',
      );
      // Before anything is written: the appeal of a rejection that no longer
      // stands is not decided, and one open is withdrawn.
      if (isOfAds) {
        const won = dto.status === 'APPROVED';
        const outcome =
          appeal.targetType === 'AD_REJECTION'
            ? await this.adReview.decideAppeal(
                tx,
                { adId: appeal.targetId ?? '', appealedAt: appeal.createdAt },
                won,
                adminId,
              )
            : (await this.adAccess.decideAppeal(
                  tx,
                  appeal.targetId ?? '',
                  won,
                  adminId,
                ))
              ? null
              : 'STALE';
        if (outcome === 'STALE') {
          await tx.appeal.updateMany({
            where: { id, status: 'PENDING' },
            data: { status: 'WITHDRAWN', resolvedAt: new Date() },
          });
          return null;
        }
        if (outcome) ad.next = outcome;
      }
      const res = await tx.appeal.update({
        where: { id },
        data: {
          status: dto.status,
          adminNotes: dto.adminNotes,
          ...(resolvedAt !== undefined ? { resolvedAt } : {}),
        },
      });

      // Won no longer: what the promotion was rejected for counts again.
      if (
        appeal.targetType === 'PROMOTION_REJECTION' &&
        appeal.targetId &&
        appeal.status === 'APPROVED' &&
        dto.status !== 'APPROVED'
      ) {
        await tx.promotion.updateMany({
          where: { id: appeal.targetId },
          data: { rejectionOverturnedAt: null },
        });
      }

      // Approving twice must not repeat the side effects.
      if (dto.status === 'APPROVED' && appeal.status !== 'APPROVED') {
        if (appeal.targetType === 'RESTRICTION' && appeal.targetId) {
          const profileId = await this.riskDetector.liftRestrictionForAppeal(
            tx,
            appeal.targetId,
          );
          if (profileId) liftedRestrictionIds.push(profileId);
        }
        if (appeal.targetType === 'STRIKE' && appeal.targetId) {
          const profileId = await this.strikesService.revokeForAppeal(
            tx,
            appeal.targetId,
          );
          if (profileId) affectedProfileIds.push(profileId);
        }
        if (appeal.targetType === 'ACCOUNT_BAN') {
          // A Profile ban or suspension is lifted on that Profile only.
          // Older appeals carry no Profile, so every restricted Profile of
          // the account is lifted.
          const restricted = appeal.targetId
            ? [{ id: appeal.targetId }]
            : await tx.profile.findMany({
                where: {
                  userId: appeal.userId,
                  OR: [
                    { isAccountBanned: true },
                    {
                      suspendedUntil: { not: null },
                      // A Profile paused because someone else got into
                      // it is protected, not sanctioned: an appeal about
                      // the account never gives it back.
                      OR: [
                        { suspensionCause: null },
                        { suspensionCause: { not: 'COMPROMISED' } },
                      ],
                    },
                  ],
                },
                select: { id: true },
              });
          for (const profile of restricted) {
            await this.strikesService.liftRestrictionForAppeal(tx, profile.id);
            affectedProfileIds.push(profile.id);
          }
          await tx.user.update({
            where: { id: appeal.userId },
            data: {
              isActive: true,
            },
          });
        }
        if (appeal.targetType === 'PROMOTION_REJECTION' && appeal.targetId) {
          // Money is told only when there is some to give back: not of one
          // never paid, nor of a payment the bank is deciding on.
          const promotion = await tx.promotion.findUnique({
            where: { id: appeal.targetId },
            select: { chargedAt: true, disputedAt: true },
          });
          ad.next =
            promotion?.chargedAt && !promotion.disputedAt
              ? 'PROMOTE_REFUNDED'
              : 'PROMOTE_AGAIN';
          // It is over all the same, but what it was rejected for no longer
          // counts against its buyer.
          await tx.promotion.updateMany({
            where: { id: appeal.targetId },
            data: { rejectionOverturnedAt: new Date() },
          });
        }
        if (appeal.targetType === 'BOT_LABEL') {
          await tx.user.update({
            where: { id: appeal.userId },
            data: {
              botLabeledAt: null,
              botLabelReason: null,
            } satisfies Prisma.UserUpdateInput,
          });
        }
        if (appeal.targetType === 'POST_REMOVAL' && appeal.targetId) {
          await this.lockAppealedPost(tx, appeal.targetId);
          // Restored by staff, after a person looked at it: it may be
          // promoted again.
          await tx.post.update({
            where: { id: appeal.targetId },
            data: {
              moderationStatus: 'VISIBLE',
              moderationPassedAt: new Date(),
            },
          });
        }
      }

      return res;
    });
    // Nothing was decided, so nobody is told of a decision.
    if (!updatedAppeal) {
      return this.prisma.appeal.findUnique({ where: { id } });
    }
    await this.strikesService.invalidateProfileCache(affectedProfileIds);
    // A ban or a bot label taken back changes every Profile of the account.
    if (
      dto.status === 'APPROVED' &&
      appeal.status !== 'APPROVED' &&
      (appeal.targetType === 'ACCOUNT_BAN' || appeal.targetType === 'BOT_LABEL')
    ) {
      await this.strikesService.invalidateAccountProfileCache(appeal.userId);
    }
    await Promise.all(
      liftedRestrictionIds.map((id) => this.actionLimits.clearRestricted(id)),
    );

    await this.prisma.adminAuditLog
      .create({
        data: {
          adminId,
          action:
            // The access to advertising is no account: giving it back is
            // written down by itself.
            dto.status === 'APPROVED' && appeal.targetType !== 'AD_ACCESS'
              ? 'ACCOUNT_RESTORED'
              : 'REPORT_REVIEWED',
          targetType: 'appeal',
          targetId: appeal.id,
          details: `Appeal ${dto.status}: ${dto.adminNotes || ''}`.trim(),
        },
      })
      .catch((e) => console.error(e));

    const statusEvent: ModerationReportFiledEvent['payload'] = {
      reportId: appeal.id,
      reporterId: appeal.userId,
      targetType: appeal.targetType,
      targetId: appeal.targetId || 'N/A',
      reason: `Appeal Status Updated: ${dto.status}. Notes: ${dto.adminNotes || 'None'}`,
    };
    this.eventEmitter.emit('moderation.report_filed', statusEvent);

    const appealProfile = await this.appealedProfile(appeal);
    if (appealProfile) {
      await this.notificationsService
        .create({
          recipientId: appealProfile.id,
          type: NotificationType.MODERATION,
          notice: {
            key: 'appeal_decided',
            outcome: dto.status,
            notes: dto.adminNotes,
            ...(ad.next && { adNext: ad.next }),
          },
          postId:
            appeal.targetType === 'POST_REMOVAL'
              ? (appeal.targetId ?? undefined)
              : undefined,
        })
        .catch((e) => console.error(e));
    }

    const appealUser = await this.prisma.user.findUnique({
      where: { id: appeal.userId },
      select: {
        email: true,
        profiles: {
          orderBy: FIRST_PROFILE_ORDER,
          select: { username: true, fullName: true },
          take: 1,
        },
      },
    });
    // Only a decision is emailed; moving an appeal back to pending is not.
    if (
      appealUser?.email &&
      (dto.status === 'APPROVED' || dto.status === 'REJECTED')
    ) {
      const profile = appealUser.profiles[0];
      await this.emailService
        .sendAppealDecisionEmail(
          appealUser.email,
          profile?.fullName || profile?.username,
          dto.status === 'APPROVED',
          dto.adminNotes,
          ad.next,
        )
        .catch((e) => console.error(e));
    }

    return updatedAppeal;
  }

  // Holds the appealed post until the transaction ends, the lock the nightly
  // erasure of removed posts takes too. A post already erased (its six
  // months were over) cannot be appealed nor restored, and says so.
  private async lockAppealedPost(
    tx: Prisma.TransactionClient,
    postId: string,
  ): Promise<void> {
    const rows = await tx.$queryRaw<
      Array<{ id: string }>
    >`SELECT id FROM posts WHERE id = ${postId} FOR UPDATE`;
    if (rows.length === 0) {
      throw AppException.NotFound(
        ErrorCode.POST_NOT_FOUND,
        'The post of this appeal is no longer kept',
      );
    }
  }

  // The Profile the appealed decision was about, to send the outcome there;
  // falls back to the account's first Profile.
  private async appealedProfile(appeal: {
    userId: string;
    targetType: string;
    targetId: string | null;
  }): Promise<{ id: string } | null> {
    if (appeal.targetType === 'STRIKE' && appeal.targetId) {
      const strike = await this.prisma.profileStrike.findUnique({
        where: { id: appeal.targetId },
        select: { profileId: true },
      });
      if (strike) return { id: strike.profileId };
    }
    if (appeal.targetType === 'ACCOUNT_BAN' && appeal.targetId) {
      return { id: appeal.targetId };
    }
    if (appeal.targetType === 'RESTRICTION' && appeal.targetId) {
      const riskCase = await this.prisma.riskCase.findUnique({
        where: { id: appeal.targetId },
        select: { profileId: true },
      });
      if (riskCase) return { id: riskCase.profileId };
    }
    if (appeal.targetType === 'PROMOTION_REJECTION' && appeal.targetId) {
      const promotion = await this.prisma.promotion.findUnique({
        where: { id: appeal.targetId },
        select: { targetType: true, targetId: true },
      });
      if (promotion) {
        const promoted = {
          where: { id: promotion.targetId },
          select: { profileId: true },
        } as const;
        const target =
          promotion.targetType === 'STORY'
            ? await this.prisma.story.findUnique(promoted)
            : await this.prisma.post.findUnique(promoted);
        if (target) return { id: target.profileId };
      }
    }
    if (appeal.targetType === 'AD_REJECTION' && appeal.targetId) {
      const ad = await this.prisma.ad.findUnique({
        where: { id: appeal.targetId },
        select: {
          adSet: { select: { campaign: { select: { profileId: true } } } },
        },
      });
      if (ad) return { id: ad.adSet.campaign.profileId };
    }
    if (appeal.targetType === 'AD_ACCESS' && appeal.targetId) {
      const withdrawal = await this.prisma.adAccessWithdrawal.findUnique({
        where: { id: appeal.targetId },
        select: { profileId: true },
      });
      if (withdrawal?.profileId) return { id: withdrawal.profileId };
    }
    return this.prisma.profile.findFirst({
      where: { userId: appeal.userId },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
  }
}
