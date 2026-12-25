import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FakeAdCampaigns,
  type FakeCampaign,
  NOT_GIVEN_BACK,
} from '../common/testing/fake-ad-campaigns.js';
import { AdAccessWithdrawalsService } from './ad-access-withdrawals.service.js';

const SHOP = 'shop';
const input = {
  profileId: SHOP,
  reason: 'FRAUD' as const,
  explanation: 'Three cards that were stolen',
};

describe('AdAccessWithdrawalsService', () => {
  let db: FakeAdCampaigns;
  let service: AdAccessWithdrawalsService;
  let emit: ReturnType<typeof vi.fn>;

  const campaign = (status: string, profileId = SHOP): FakeCampaign => {
    const row = {
      ...db.stamp(),
      profileId,
      name: 'Spring',
      objective: 'REACH',
      status,
      disputedAt: null,
      spentCents: 300,
    } as FakeCampaign;
    db.campaigns.push(row);
    return row;
  };
  const paid = ({ id }: FakeCampaign) => {
    const payment = {
      ...db.stamp(),
      campaignId: id,
      userId: 'ana',
      status: 'PAID',
      budgetCents: 1000,
      vatCents: 210,
      totalCents: 1210,
      budgetRaises: null,
      ...NOT_GIVEN_BACK,
    };
    db.payments.push(payment as never);
    return payment;
  };
  const notices = () => emit.mock.calls.map(([, sent]) => sent);

  beforeEach(() => {
    db = new FakeAdCampaigns();
    db.profiles.push(
      ...[
        [SHOP, 'ana'],
        ['second', 'ana'],
        ['rival', 'eva'],
      ].map(
        ([id, userId]) =>
          ({ id, userId, username: id, accountType: 'BUSINESS' }) as never,
      ),
    );
    emit = vi.fn();
    service = new AdAccessWithdrawalsService(
      db.prisma() as never,
      { emit } as never,
    );
  });

  it('ends the campaigns of every Profile of the person and gives back what they did not spend', async () => {
    const running = ['IN_REVIEW', 'ACTIVE', 'PAUSED'].map((status) =>
      campaign(status, status === 'PAUSED' ? 'second' : SHOP),
    );
    const payments = running.map(paid);
    const draft = campaign('DRAFT');
    const over = campaign('COMPLETED');
    const others = campaign('ACTIVE', 'rival');
    const theirs = paid(others);

    await service.withdraw('staff-1', input);

    expect(running.map(({ status }) => status)).toEqual(
      Array(3).fill('CANCELLED'),
    );
    for (const payment of payments) {
      expect(payment.refundBudgetCents).toBe(700);
    }
    expect([draft.status, over.status, others.status]).toEqual([
      'DRAFT',
      'COMPLETED',
      'ACTIVE',
    ]);
    expect(theirs.refundBudgetCents).toBeNull();
  });

  it('gives back what a rejected campaign was paid, so an appeal does not bring it back paid', async () => {
    const rejected = campaign('REJECTED');
    const payment = paid(rejected);
    await service.withdraw('staff-1', input);
    expect(rejected.status).toBe('REJECTED');
    expect(payment.refundBudgetCents).toBe(700);
  });

  it('is written down and told, with its reason', async () => {
    await service.withdraw('staff-1', input);
    expect(db.withdrawals).toMatchObject([
      { userId: 'ana', withdrawnById: 'staff-1', restoredAt: null, ...input },
    ]);
    expect(db.auditLogs).toMatchObject([
      {
        adminId: 'staff-1',
        action: 'AD_ACCESS_WITHDRAWN',
        targetType: 'profile',
        targetId: SHOP,
        details: 'Withdrawn: FRAUD',
      },
    ]);
    expect(notices()).toEqual([
      {
        recipientId: SHOP,
        type: 'MODERATION',
        notice: {
          key: 'ad_access_withdrawn',
          reason: 'FRAUD',
          explanation: input.explanation,
        },
        targetType: 'ad_access_withdrawn',
        targetId: db.withdrawals[0].id,
      },
    ]);
  });

  it('is one for each person, also when two of the staff do it at once', async () => {
    const done = await Promise.allSettled([
      service.withdraw('staff-1', input),
      service.withdraw('staff-2', { ...input, profileId: 'second' }),
    ]);
    expect(done.map(({ status }) => status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(db.withdrawals).toHaveLength(1);
    await expect(service.withdraw('staff-1', input)).rejects.toMatchObject({
      errorCode: 'ADS_ACCESS_WITHDRAWN',
    });
    await expect(
      service.withdraw('staff-1', { ...input, profileId: 'nobody' }),
    ).rejects.toMatchObject({ errorCode: 'PROFILE_NOT_FOUND' });
  });

  it('is given back once, closes its appeal and is told', async () => {
    await service.withdraw('staff-1', input);
    const { id } = db.withdrawals[0];
    const appeal = { targetId: id, targetType: 'AD_ACCESS', status: 'PENDING' };
    db.appeals.push({ id: 'appeal', ...appeal });
    emit.mockClear();

    await service.restore('staff-2', id);

    expect(db.withdrawals[0]).toMatchObject({
      restoredAt: expect.any(Date),
      restoredById: 'staff-2',
    });
    expect(db.appeals[0].status).toBe('WITHDRAWN');
    expect(db.auditLogs[1]).toMatchObject({ action: 'AD_ACCESS_RESTORED' });
    expect(notices()).toMatchObject([
      { recipientId: SHOP, notice: { key: 'ad_access_restored' } },
    ]);
    await expect(service.restore('staff-2', id)).rejects.toMatchObject({
      errorCode: 'AD_ACCESS_NOT_WITHDRAWN',
    });
    // It may be withdrawn again.
    await service.withdraw('staff-1', input);
    expect(db.withdrawals).toHaveLength(2);
  });

  it('is not withdrawn again by whoever an appeal overturned, while somebody else can', async () => {
    await service.withdraw('staff-1', input);
    const [{ id }] = db.withdrawals;
    await service.restore('staff-2', id);
    // Given back without an appeal, anybody may.
    await service.withdraw('staff-1', input);
    const last = db.withdrawals[1];
    last.createdAt = new Date(Date.now() + 1000);
    await service.restore('staff-2', last.id);
    db.appeals.push({
      id: 'appeal',
      targetId: last.id,
      targetType: 'AD_ACCESS',
      status: 'APPROVED',
    });
    await expect(service.withdraw('staff-1', input)).rejects.toMatchObject({
      errorCode: 'APPEAL_NEEDS_ANOTHER_REVIEWER',
    });
    expect(db.withdrawals).toHaveLength(2);
    db.staffAlone = true;
    await service.withdraw('staff-1', input);
    expect(db.withdrawals).toHaveLength(3);
  });

  it('tells nobody when the Profile is gone', async () => {
    db.withdrawals.push({ id: 'old', userId: 'ana', profileId: null });
    db.withdrawals[0].restoredAt = null;
    await service.restore('staff-1', 'old');
    expect(emit).not.toHaveBeenCalled();
  });

  it('lists those in force, the last first', async () => {
    await service.withdraw('staff-1', input);
    await service.withdraw('staff-1', { ...input, profileId: 'rival' });
    db.withdrawals.push({ id: 'over', restoredAt: new Date() });
    const { data, meta } = await service.list(1, 20);
    expect(meta.total).toBe(2);
    expect(data.map(({ username }) => username)).toEqual(['rival', SHOP]);
    expect(data[1]).toEqual({
      id: db.withdrawals[0].id,
      reason: 'FRAUD',
      explanation: input.explanation,
      withdrawnAt: expect.stringMatching(/Z$/),
      username: SHOP,
    });
    db.profiles = [];
    expect((await service.list(1, 20)).data[0].username).toBeNull();
  });
});
