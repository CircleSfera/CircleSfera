import {
  type AdApprovalBlocker,
  type AdReviewItem,
  type AdReviewStatus,
  type DecideAdInput,
  ErrorCode,
  type NotificationCreateEvent,
} from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AdminAction, NotificationType, type Prisma } from '@prisma/client';
import { adAccessWithdrawalOf } from '../common/ads/ad-access.js';
import { LIVE_AD_PAYMENT } from '../common/ads/ad-live-payments.js';
import {
  askForReview,
  hasAddressToCheck,
  holdAdCampaign,
  RUNNING_AD_CAMPAIGN,
  settleAdReview,
} from '../common/ads/ad-review.js';
import {
  createPaginatedResult,
  type PaginatedResult,
} from '../common/dto/pagination.dto.js';
import { AppException } from '../common/errors/app.exception.js';
import { assertAnotherReviewer } from '../common/policies/another-reviewer.policy.js';
import { utcDay } from '../common/promotions/promotion-pacing.js';
import { resolveMediaFields } from '../common/utils/media-lifecycle.util.js';
import type { AdAfterAppeal, Notice } from '../notifications/notice-copy.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AD_SELECT, reviewView } from './ad-campaign-view.js';
import { ADVERTISABLE_POST } from './ad-post.js';
import { AdsAccessService } from './ads-access.service.js';

export const AD_REVIEW_PAGE_DEFAULT = 20;

const REVIEW_SELECT = {
  ...AD_SELECT,
  decidedVersion: true,
  reviewedById: true,
  overturnedReviewerId: true,
  post: {
    select: {
      id: true,
      type: true,
      caption: true,
      media: { orderBy: { order: 'asc' }, include: { media: true } },
    },
  },
  adSet: {
    select: {
      startsOn: true,
      endsOn: true,
      countries: true,
      topics: true,
      placements: true,
      campaign: {
        select: {
          id: true,
          name: true,
          objective: true,
          status: true,
          disputedAt: true,
          profile: {
            select: {
              id: true,
              username: true,
              userId: true,
              companyVerifications: {
                where: { status: 'APPROVED' },
                orderBy: { decidedAt: 'desc' },
                take: 1,
                select: { legalName: true },
              },
            },
          },
          payments: {
            where: { status: 'PAID' },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: {
              refundBudgetCents: true,
              closedAt: true,
              billingCountry: true,
              billingPostalCode: true,
              vatCents: true,
              totalCents: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.AdSelect;

type ReviewRow = Prisma.AdGetPayload<{ select: typeof REVIEW_SELECT }>;

// Staff approve or reject each ad before it is shown. What they decide moves
// its campaign, in common/ads/ad-review.ts.
@Injectable()
export class AdReviewService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AdsAccessService) private readonly access: AdsAccessService,
    @Inject(EventEmitter2) private readonly events: EventEmitter2,
  ) {}

  // The ads in a state of review: those that wait, the one that waits
  // longest first; those decided, the last decided first.
  async list(
    status: AdReviewStatus = 'PENDING',
    page = 1,
    limit = AD_REVIEW_PAGE_DEFAULT,
  ): Promise<PaginatedResult<AdReviewItem>> {
    const waiting = status === 'PENDING';
    const where = {
      reviewStatus: status,
      submittedAt: { not: null },
      // Nothing is left to decide of a campaign that is over.
      ...(waiting && {
        adSet: { campaign: { status: { in: [...RUNNING_AD_CAMPAIGN] } } },
      }),
    } satisfies Prisma.AdWhereInput;
    const [rows, total] = await Promise.all([
      this.prisma.ad.findMany({
        where,
        orderBy: waiting
          ? [{ submittedAt: 'asc' }, { id: 'asc' }]
          : [{ reviewedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: REVIEW_SELECT,
      }),
      this.prisma.ad.count({ where }),
    ]);
    const data = await Promise.all(rows.map((row) => this.item(row)));
    return createPaginatedResult(data, total, page, limit);
  }

  // An ad waiting is approved or rejected; one approved may be rejected
  // later. One rejected is approved only by an appeal, or by changing it.
  async decide(
    adminId: string,
    id: string,
    input: DecideAdInput,
  ): Promise<AdReviewItem> {
    const { decision } = input;
    const approve = decision === 'APPROVED';
    const told = await this.prisma.$transaction(async (tx) => {
      const found = await tx.ad.findUnique({
        where: { id },
        select: { adSet: { select: { campaignId: true } } },
      });
      if (!found) throw this.notFound();
      const { campaignId } = found.adSet;
      await holdAdCampaign(tx, campaignId);
      const ad = await tx.ad.findUnique({
        where: { id },
        select: REVIEW_SELECT,
      });
      if (!ad) throw this.notFound();
      const { campaign } = ad.adSet;
      const running = (RUNNING_AD_CAMPAIGN as readonly string[]).includes(
        campaign.status,
      );
      if (
        !running ||
        ad.reviewStatus === 'REJECTED' ||
        ad.reviewStatus === decision
      ) {
        throw AppException.Conflict(
          ErrorCode.AD_REVIEW_CLOSED,
          'This ad does not wait for this decision',
        );
      }
      if (ad.submittedAt?.getTime() !== Date.parse(input.submittedAt)) {
        throw AppException.Conflict(
          ErrorCode.AD_CHANGED_SINCE_REVIEW,
          'The ad has changed since it was looked at',
        );
      }
      // Whoever an appeal overturned does not undo it.
      await assertAnotherReviewer(
        tx,
        ad.overturnedReviewerId,
        adminId,
        'content',
      );
      if (approve) await this.assertApprovable(tx, ad, input);

      await tx.ad.update({
        where: { id },
        data: {
          reviewStatus: decision,
          reviewedAt: new Date(),
          decidedVersion: ad.submittedAt,
          reviewedById: adminId,
          rejectionRule: approve ? null : input.rule,
          rejectionReason: approve ? null : input.reason,
        },
      });
      await tx.adminAuditLog.create({
        data: {
          adminId,
          action: approve ? AdminAction.AD_APPROVED : AdminAction.AD_REJECTED,
          targetType: 'ad',
          targetId: id,
          details: approve
            ? `Approved${addressToCheck(ad) ? '; no VAT, address checked' : ''}`
            : `Rejected: ${input.rule}`,
        },
      });
      const status = await settleAdReview(tx, campaignId);
      const reviews = await tx.ad.findMany({
        where: { adSet: { campaignId } },
        select: { reviewStatus: true },
      });
      const has = (review: AdReviewStatus) =>
        reviews.some(({ reviewStatus }) => reviewStatus === review);
      // Nothing waits, and something of it can be shown.
      const approved =
        !campaign.disputedAt && has('APPROVED') && !has('PENDING');
      return { ad, status, approved };
    });

    this.tell(input, told);
    const row = await this.prisma.ad.findUnique({
      where: { id },
      select: REVIEW_SELECT,
    });
    if (!row) throw this.notFound();
    return this.item(row);
  }

  // The appeal of a rejection is decided, in the transaction that writes it.
  // Lost, the rejection stays. Won, the ad is approved if nothing is left to
  // look at; it is reviewed anew if it changed after it was rejected, if the
  // company's address has to be checked, or if it cannot be approved now.
  // A political ad is never shown, so its appeal cannot be won.
  // Answers what is left before the ad is shown, or null for nothing.
  // STALE: the rejection appealed no longer stands, for the ad is gone, or was
  // changed or decided again since.
  async decideAppeal(
    tx: Prisma.TransactionClient,
    appeal: { adId: string; appealedAt: Date },
    won: boolean,
    adminId: string,
  ): Promise<'STALE' | AdAfterAppeal | null> {
    const where = { id: appeal.adId };
    const found = await tx.ad.findUnique({
      where,
      select: { adSet: { select: { campaignId: true } } },
    });
    if (!found) return 'STALE';
    const { campaignId } = found.adSet;
    await holdAdCampaign(tx, campaignId);
    const ad = await tx.ad.findUnique({ where, select: REVIEW_SELECT });
    if (
      ad?.reviewStatus !== 'REJECTED' ||
      !ad.reviewedAt ||
      ad.reviewedAt > appeal.appealedAt
    ) {
      return 'STALE';
    }
    if (!won) return null;

    // A dispute stops the campaign, not the decision about the ad.
    const blockers = (await this.blockers(tx, ad)).filter(
      (blocker) => blocker !== 'CAMPAIGN_DISPUTED',
    );
    if (blockers.includes('POLITICAL_AD')) throw this.notApprovable(blockers);
    const changed = ad.submittedAt?.getTime() !== ad.decidedVersion?.getTime();
    const again = changed || blockers.length > 0 || addressToCheck(ad);
    if (again) {
      await askForReview(tx, where, 'IN_REVIEW');
    } else {
      await tx.ad.update({
        where,
        data: {
          reviewStatus: 'APPROVED',
          reviewedAt: new Date(),
          reviewedById: adminId,
          rejectionRule: null,
          rejectionReason: null,
        },
      });
    }
    await tx.ad.update({
      where,
      data: { overturnedReviewerId: ad.reviewedById },
    });
    const status = await settleAdReview(tx, campaignId);
    if (status === 'CANCELLED' || status === 'COMPLETED') return 'OVER';
    // Given back, the campaign is paid again before anybody looks at the ad,
    // by whoever may still advertise.
    if (status === 'DRAFT') {
      const { userId } = ad.adSet.campaign.profile;
      return (await adAccessWithdrawalOf(tx, userId))
        ? 'NO_ACCESS'
        : 'PAY_AGAIN';
    }
    return again ? 'REVIEW' : null;
  }

  private notApprovable(blockers: AdApprovalBlocker[]) {
    return AppException.Conflict(
      ErrorCode.AD_NOT_APPROVABLE,
      'This ad cannot be approved now',
      { blockers },
    );
  }

  private async assertApprovable(
    tx: Prisma.TransactionClient,
    ad: ReviewRow,
    { addressChecked }: DecideAdInput,
  ): Promise<void> {
    const blockers = await this.blockers(tx, ad);
    if (blockers.length > 0) throw this.notApprovable(blockers);
    if (addressToCheck(ad) && !addressChecked) {
      throw AppException.Conflict(
        ErrorCode.AD_ADDRESS_UNCHECKED,
        'Check the address of the company first',
      );
    }
  }

  private async blockers(
    db: Pick<Prisma.TransactionClient, 'post'>,
    ad: ReviewRow,
  ): Promise<AdApprovalBlocker[]> {
    const { campaign } = ad.adSet;
    const [refusal, post] = await Promise.all([
      this.access.refusal({
        userId: campaign.profile.userId,
        profileId: campaign.profile.id,
      }),
      ad.postId
        ? db.post.findFirst({
            where: {
              id: ad.postId,
              profileId: campaign.profile.id,
              ...ADVERTISABLE_POST,
            },
            select: { id: true },
          })
        : null,
    ]);
    const blocks: Array<[AdApprovalBlocker, boolean]> = [
      ['CAMPAIGN_DISPUTED', campaign.disputedAt !== null],
      ['ADVERTISER_NOT_ALLOWED', refusal !== null],
      ['POST_NOT_AVAILABLE', !post],
      ['POLITICAL_AD', ad.political],
    ];
    return blocks.flatMap(([blocker, applies]) => (applies ? blocker : []));
  }

  // A rejection is told at once, with its reason; what was approved once
  // nothing of the campaign waits, not ad by ad.
  private tell(
    { decision, rule, reason }: DecideAdInput,
    told: { ad: ReviewRow; status: string | null; approved: boolean },
  ): void {
    const { campaign } = told.ad.adSet;
    const send = (notice: Notice, targetId: string) =>
      this.events.emit('notification.create', {
        recipientId: campaign.profile.id,
        type: NotificationType.MODERATION,
        notice,
        targetType: notice.key,
        targetId,
      } satisfies NotificationCreateEvent['payload']);
    if (decision === 'REJECTED' && rule && reason) {
      send(
        {
          key: 'ad_rejected',
          ad: told.ad.name,
          rule,
          reason,
          campaignRejected: told.status === 'REJECTED',
        },
        told.ad.id,
      );
    }
    // An ad taken down later finishes no review.
    if (told.approved && told.ad.reviewStatus === 'PENDING') {
      send(
        { key: 'ad_campaign_approved', campaign: campaign.name },
        campaign.id,
      );
    }
  }

  private async item(ad: ReviewRow): Promise<AdReviewItem> {
    const { campaign, startsOn, endsOn, ...audience } = ad.adSet;
    const withdrawal = await adAccessWithdrawalOf(
      this.prisma,
      campaign.profile.userId,
    );
    return {
      id: ad.id,
      name: ad.name,
      review: reviewView(ad),
      submittedAt: (ad.submittedAt ?? ad.createdAt).toISOString(),
      post: ad.post && {
        id: ad.post.id,
        type: ad.post.type,
        caption: ad.post.caption,
        media: ad.post.media
          .map(resolveMediaFields)
          .map(({ id, url, type, thumbnailUrl }) => ({
            id,
            url,
            type,
            thumbnailUrl,
          })),
      },
      destinationUrl: ad.destinationUrl,
      payerName: ad.payerName,
      political: ad.political,
      adSet: {
        startsOn: utcDay(startsOn),
        endsOn: utcDay(endsOn),
        ...audience,
      },
      campaign: {
        id: campaign.id,
        name: campaign.name,
        objective: campaign.objective,
        status: campaign.status,
      },
      advertiser: {
        profileId: campaign.profile.id,
        username: campaign.profile.username,
        companyName:
          campaign.profile.companyVerifications[0]?.legalName ?? null,
        accessWithdrawn: withdrawal !== null,
      },
      payments: paymentsToLookAt(ad).map((payment) => ({
        country: payment.billingCountry,
        postalCode: payment.billingPostalCode,
        vatCents: payment.vatCents ?? 0,
        totalCents: payment.totalCents ?? 0,
      })),
      addressToCheck: addressToCheck(ad),
      blockers: await this.blockers(this.prisma, ad),
    };
  }

  private notFound() {
    return AppException.NotFound(ErrorCode.AD_NOT_FOUND, 'No ad has this id');
  }
}

// Of the payments that pay for the campaign, the ones that charged a Spanish
// company no VAT, one for each postal code; or else the last of all.
const paymentsToLookAt = (ad: ReviewRow) => {
  const { payments } = ad.adSet.campaign;
  const toCheck = payments.filter(
    (payment) =>
      payment.refundBudgetCents === LIVE_AD_PAYMENT.refundBudgetCents &&
      payment.closedAt === LIVE_AD_PAYMENT.closedAt &&
      hasAddressToCheck(payment),
  );
  if (toCheck.length === 0) return payments.slice(0, 1);
  return toCheck.filter(
    ({ billingPostalCode }, i) =>
      toCheck.findIndex(
        (other) => other.billingPostalCode === billingPostalCode,
      ) === i,
  );
};

const addressToCheck = (ad: ReviewRow) =>
  paymentsToLookAt(ad).some(hasAddressToCheck);
