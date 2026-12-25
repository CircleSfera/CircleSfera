import {
  type AdAccessWithdrawalItem,
  ErrorCode,
  type NotificationCreateEvent,
  type WithdrawAdAccessInput,
} from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AdminAction, NotificationType, type Prisma } from '@prisma/client';
import { adAccessWithdrawalOf } from '../common/ads/ad-access.js';
import {
  closeAdPayments,
  LIVE_AD_PAYMENT,
} from '../common/ads/ad-live-payments.js';
import { RUNNING_AD_CAMPAIGN } from '../common/ads/ad-review.js';
import {
  createPaginatedResult,
  type PaginatedResult,
} from '../common/dto/pagination.dto.js';
import { AppException } from '../common/errors/app.exception.js';
import { assertAnotherReviewer } from '../common/policies/another-reviewer.policy.js';
import type { Notice } from '../notifications/notice-copy.js';
import { PrismaService } from '../prisma/prisma.service.js';

// Of somebody with many campaigns it takes longer than a transaction may by
// default.
const WITHDRAW_TRANSACTION = { timeout: 30_000, maxWait: 5_000 };

const ITEM_SELECT = {
  id: true,
  reason: true,
  explanation: true,
  createdAt: true,
  profile: { select: { id: true, username: true } },
} satisfies Prisma.AdAccessWithdrawalSelect;

// Staff take the access to advertising from a person, and give it back. It
// ends the campaigns of all their Profiles, for good: what they did not spend
// is given back like that of any other. Promotions are not touched.
@Injectable()
export class AdAccessWithdrawalsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(EventEmitter2) private readonly events: EventEmitter2,
  ) {}

  // Those in force, the last first.
  async list(
    page: number,
    limit: number,
  ): Promise<PaginatedResult<AdAccessWithdrawalItem>> {
    const where = { restoredAt: null };
    const [rows, total] = await Promise.all([
      this.prisma.adAccessWithdrawal.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: ITEM_SELECT,
      }),
      this.prisma.adAccessWithdrawal.count({ where }),
    ]);
    const data = rows.map(
      ({ id, reason, explanation, createdAt, profile }) => ({
        id,
        reason,
        explanation,
        withdrawnAt: createdAt.toISOString(),
        username: profile?.username ?? null,
      }),
    );
    return createPaginatedResult(data, total, page, limit);
  }

  async withdraw(adminId: string, input: WithdrawAdAccessInput): Promise<void> {
    const { profileId, reason, explanation } = input;
    const id = await this.prisma.$transaction(async (tx) => {
      const profile = await tx.profile.findUnique({
        where: { id: profileId },
        select: { userId: true },
      });
      if (!profile) {
        throw AppException.NotFound(
          ErrorCode.PROFILE_NOT_FOUND,
          'Profile not found',
        );
      }
      const { userId } = profile;
      // Two at once are one after the other, and so is a payment of theirs:
      // it either is ended here or finds the withdrawal.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR NO KEY UPDATE`;
      if (await adAccessWithdrawalOf(tx, userId)) {
        throw AppException.Conflict(
          ErrorCode.ADS_ACCESS_WITHDRAWN,
          'The access to advertising is withdrawn already',
        );
      }
      await this.assertNotOverturned(tx, userId, adminId);
      const withdrawal = await tx.adAccessWithdrawal.create({
        data: {
          userId,
          profileId,
          reason,
          explanation,
          withdrawnById: adminId,
        },
        select: { id: true },
      });
      await tx.adminAuditLog.create({
        data: {
          adminId,
          action: AdminAction.AD_ACCESS_WITHDRAWN,
          targetType: 'profile',
          targetId: profileId,
          details: `Withdrawn: ${reason}`,
        },
      });
      await this.endCampaignsOf(tx, userId);
      return withdrawal.id;
    }, WITHDRAW_TRANSACTION);
    this.tell(
      profileId,
      { key: 'ad_access_withdrawn', reason, explanation },
      id,
    );
  }

  async restore(adminId: string, id: string): Promise<void> {
    const profileId = await this.prisma.$transaction(async (tx) => {
      const withdrawal = await this.giveBack(tx, id, adminId);
      if (!withdrawal) {
        throw AppException.Conflict(
          ErrorCode.AD_ACCESS_NOT_WITHDRAWN,
          'This withdrawal is not in force',
        );
      }
      // Its appeal has nothing left to decide.
      await tx.appeal.updateMany({
        where: { targetType: 'AD_ACCESS', targetId: id, status: 'PENDING' },
        data: { status: 'WITHDRAWN', resolvedAt: new Date() },
      });
      return withdrawal.profileId;
    });
    if (profileId) this.tell(profileId, { key: 'ad_access_restored' }, id);
  }

  // The appeal of a withdrawal is decided, in the transaction that writes it.
  // Answers whether it could be: one given back already leaves nothing to
  // decide.
  async decideAppeal(
    tx: Prisma.TransactionClient,
    id: string,
    won: boolean,
    adminId: string,
  ): Promise<boolean> {
    if (won) return (await this.giveBack(tx, id, adminId)) !== null;
    return this.holdInForce(tx, id);
  }

  // Holds a withdrawal and answers whether it is in force: one given back at
  // the same moment is seen.
  async holdInForce(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<boolean> {
    await tx.$queryRaw`SELECT id FROM "ad_access_withdrawals" WHERE id = ${id} FOR UPDATE`;
    const inForce = await tx.adAccessWithdrawal.count({
      where: { id, restoredAt: null },
    });
    return inForce > 0;
  }

  private async giveBack(
    tx: Prisma.TransactionClient,
    id: string,
    adminId: string,
  ): Promise<{ profileId: string | null } | null> {
    await tx.$queryRaw`SELECT id FROM "ad_access_withdrawals" WHERE id = ${id} FOR UPDATE`;
    const { count } = await tx.adAccessWithdrawal.updateMany({
      where: { id, restoredAt: null },
      data: { restoredAt: new Date(), restoredById: adminId },
    });
    if (count === 0) return null;
    await tx.adminAuditLog.create({
      data: {
        adminId,
        action: AdminAction.AD_ACCESS_RESTORED,
        targetType: 'ad_access',
        targetId: id,
      },
    });
    return tx.adAccessWithdrawal.findUnique({
      where: { id },
      select: { profileId: true },
    });
  }

  // Whoever an appeal overturned does not withdraw it again.
  private async assertNotOverturned(
    tx: Prisma.TransactionClient,
    userId: string,
    adminId: string,
  ): Promise<void> {
    const last = await tx.adAccessWithdrawal.findFirst({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, withdrawnById: true },
    });
    if (!last) return;
    const won = await tx.appeal.count({
      where: { targetType: 'AD_ACCESS', targetId: last.id, status: 'APPROVED' },
    });
    if (won === 0) return;
    await assertAnotherReviewer(tx, last.withdrawnById, adminId, 'content');
  }

  // Every campaign is held, a draft too, so none changes meanwhile.
  private async endCampaignsOf(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<void> {
    const campaigns = await tx.adCampaign.findMany({
      where: {
        profile: { userId },
        status: { in: ['DRAFT', ...RUNNING_AD_CAMPAIGN, 'REJECTED'] },
      },
      // Always in the same order, so two changes at once never wait for each
      // other.
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    if (campaigns.length === 0) return;
    const ids = campaigns.map(({ id }) => id);
    await tx.$queryRaw`SELECT id FROM "ad_campaigns" WHERE id = ANY(${ids}) ORDER BY id FOR UPDATE`;
    await tx.adCampaign.updateMany({
      where: { id: { in: ids }, status: { in: [...RUNNING_AD_CAMPAIGN] } },
      data: { status: 'CANCELLED' },
    });
    // One rejected too: an appeal won later does not bring it back paid.
    const live = await tx.adCampaignPayment.findMany({
      where: { campaignId: { in: ids }, ...LIVE_AD_PAYMENT },
      select: { campaignId: true },
    });
    for (const id of new Set(live.flatMap((one) => one.campaignId ?? []))) {
      await closeAdPayments(tx, id);
    }
  }

  private tell(profileId: string, notice: Notice, targetId: string): void {
    this.events.emit('notification.create', {
      recipientId: profileId,
      type: NotificationType.MODERATION,
      notice,
      targetType: notice.key,
      targetId,
    } satisfies NotificationCreateEvent['payload']);
  }
}
