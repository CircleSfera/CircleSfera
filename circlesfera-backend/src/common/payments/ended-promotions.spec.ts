import { beforeEach, describe, expect, it } from 'vitest';
import { FakeAdCampaigns } from '../testing/fake-ad-campaigns.js';
import { endPromotionsOf } from './ended-promotions.js';

describe('endPromotionsOf', () => {
  let db: FakeAdCampaigns;
  const promotion = (id: string, fields: Record<string, unknown> = {}) =>
    db.promotions.push({
      id,
      userId: 'ana',
      status: 'ACTIVE',
      budgetCents: 600,
      chargedAt: new Date(),
      rejectionRule: null,
      rejectionReason: null,
      ...fields,
    });
  const end = () =>
    db
      .prisma()
      .$transaction((tx) =>
        endPromotionsOf(tx as Parameters<typeof endPromotionsOf>[0], 'ana'),
      );

  beforeEach(() => {
    db = new FakeAdCampaigns();
  });

  it('ends the ones on show and keeps them, for what they did not spend to be given back', async () => {
    promotion('active');
    promotion('paused', { status: 'PAUSED' });
    promotion('over', { status: 'COMPLETED' });
    promotion('rejected', {
      status: 'REJECTED',
      rejectionRule: 'BUYER_UNDER_18',
      rejectionReason: 'Facts',
    });
    await end();
    expect(
      db.promotions.map(({ id, status, rejectionRule, rejectionReason }) => [
        id,
        status,
        rejectionRule,
        rejectionReason,
      ]),
    ).toEqual([
      ['active', 'CANCELLED', null, null],
      ['paused', 'CANCELLED', null, null],
      ['over', 'COMPLETED', null, null],
      ['rejected', 'REJECTED', null, null],
    ]);
  });

  it('deletes the ones never paid and the ones spent whole, and touches nobody else', async () => {
    promotion('unpaid', { status: 'PENDING', chargedAt: null });
    promotion('spent', { status: 'COMPLETED', budgetCents: 0 });
    promotion('of-bea', { userId: 'bea' });
    await end();
    expect(db.promotions).toEqual([
      expect.objectContaining({ id: 'of-bea', status: 'ACTIVE' }),
    ]);
  });
});
