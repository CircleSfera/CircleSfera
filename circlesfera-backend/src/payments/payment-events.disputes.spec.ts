import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paymentEventServices } from './testing/payment-event-services.js';

// Disputes mirrored from the payment provider: one row per dispute, kept in
// step with what the provider reports.
describe('What the provider tells of disputes', () => {
  const prisma = {
    paymentDispute: {
      findUnique: vi.fn(),
      createMany: vi.fn(),
      updateMany: vi.fn(),
    },
    transaction: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
  };
  let events: ReturnType<typeof paymentEventServices>;

  const dispute = {
    id: 'dp_1',
    amount: 1999,
    currency: 'eur',
    reason: 'fraudulent',
    status: 'needs_response',
    created: 1_790_000_000,
    charge: 'ch_1',
    payment_intent: { id: 'pi_1' },
    evidence_details: { due_by: 1_790_600_000 },
  };
  const saved = () => prisma.paymentDispute.createMany.mock.calls[0][0];
  const created = () => saved().data[0];
  const changed = () => prisma.paymentDispute.updateMany.mock.calls[0][0];

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.paymentDispute.findUnique.mockResolvedValue(null);
    prisma.transaction.findUnique.mockResolvedValue({ id: 'tx_1' });
    events = paymentEventServices(prisma as never);
  });

  it('stores a new dispute with its amount in cents, reason, state and due day', async () => {
    await events.disputes.syncDispute(dispute);

    expect(prisma.transaction.findUnique).toHaveBeenCalledWith({
      where: { stripePaymentIntentId: 'pi_1' },
      select: { id: true, senderId: true },
    });
    expect(created()).toEqual({
      stripeDisputeId: 'dp_1',
      openedAt: new Date(1_790_000_000 * 1000),
      stripeChargeId: 'ch_1',
      stripePaymentIntentId: 'pi_1',
      transactionId: 'tx_1',
      amountCents: 1999,
      currency: 'EUR',
      reason: 'fraudulent',
      status: 'needs_response',
      evidenceDueBy: new Date(1_790_600_000 * 1000),
      closedAt: null,
    });
  });

  it('keeps a dispute whose payment has no Transaction', async () => {
    prisma.transaction.findUnique.mockResolvedValue(null);

    await events.disputes.syncDispute(dispute);

    expect(created().transactionId).toBeNull();
    expect(created().stripePaymentIntentId).toBe('pi_1');
  });

  it('says whose a dispute is from who sent its payment, without asking the provider', async () => {
    prisma.transaction.findUnique.mockResolvedValue({
      id: 'tx_1',
      senderId: 'user-1',
    });
    const findCustomerId = vi.fn();

    await events.disputes.syncDispute(dispute, findCustomerId);

    expect(created().userId).toBe('user-1');
    // Made by another notice at the same moment, it is left as it is.
    expect(saved().skipDuplicates).toBe(true);
    expect(findCustomerId).not.toHaveBeenCalled();
  });

  it('says whose a dispute of a plan invoice is from the customer that was charged', async () => {
    prisma.transaction.findUnique.mockResolvedValue(null);
    prisma.user.findUnique.mockResolvedValue({ id: 'user-2' });

    await events.disputes.syncDispute(dispute, async () => 'cus_9');

    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { stripeCustomerId: 'cus_9' },
      select: { id: true },
    });
    expect(created().userId).toBe('user-2');
  });

  it('keeps a dispute with no account when the customer is not known or is nobody here', async () => {
    prisma.transaction.findUnique.mockResolvedValue(null);
    prisma.user.findUnique.mockResolvedValue(null);

    await events.disputes.syncDispute(dispute, async () => undefined);
    await events.disputes.syncDispute(dispute, async () => 'cus_nobody');

    const { createMany, updateMany } = prisma.paymentDispute;
    expect(createMany).toHaveBeenCalledTimes(2);
    for (const [call] of createMany.mock.calls) {
      expect(call.data[0]).not.toHaveProperty('userId');
    }
    // Nothing is written over an account another notice may have set.
    expect(updateMany).toHaveBeenCalledTimes(2);
    for (const [call] of updateMany.mock.calls) {
      expect(call.data).not.toHaveProperty('userId');
    }
  });

  it('keeps the account already known, and does not ask the provider again', async () => {
    prisma.transaction.findUnique.mockResolvedValue(null);
    prisma.paymentDispute.findUnique.mockResolvedValue({
      status: 'needs_response',
      userId: 'user-2',
    });
    const findCustomerId = vi.fn();

    await events.disputes.syncDispute(
      { ...dispute, status: 'under_review' },
      findCustomerId,
    );

    expect(changed().data.userId).toBe('user-2');
    expect(findCustomerId).not.toHaveBeenCalled();
  });

  it('updates the same row when the provider reports a change', async () => {
    prisma.paymentDispute.findUnique.mockResolvedValue({
      status: 'needs_response',
    });

    await events.disputes.syncDispute({ ...dispute, status: 'under_review' });

    expect(prisma.paymentDispute.createMany).not.toHaveBeenCalled();
    // Unless it was closed since it was read.
    expect(changed().where).toEqual({
      stripeDisputeId: 'dp_1',
      status: { notIn: ['won', 'lost', 'prevented', 'warning_closed'] },
    });
    expect(changed().data.status).toBe('under_review');
    expect(changed().data).not.toHaveProperty('openedAt');
  });

  it('never puts an inquiry in the place of a dispute written meanwhile', async () => {
    await events.disputes.syncDispute({
      ...dispute,
      status: 'warning_needs_response',
    });

    expect(changed().where.status).toMatchObject({ startsWith: 'warning_' });
  });

  it('closes a dispute: no due day any more and the closing time set', async () => {
    await events.disputes.syncDispute({ ...dispute, status: 'lost' });

    // The first notice of a dispute may already close it.
    expect(created()).toMatchObject({
      status: 'lost',
      closedAt: expect.any(Date),
    });
    // Whatever state another notice left it in.
    expect(changed().where).toEqual({ stripeDisputeId: 'dp_1' });
    expect(changed().data.status).toBe('lost');
    expect(changed().data.evidenceDueBy).toBeNull();
    expect(changed().data.closedAt).toBeInstanceOf(Date);
  });

  it('does not reopen a closed dispute when an older update arrives late', async () => {
    prisma.paymentDispute.findUnique.mockResolvedValue({ status: 'won' });

    await events.disputes.syncDispute({ ...dispute, status: 'needs_response' });

    expect(prisma.paymentDispute.createMany).not.toHaveBeenCalled();
    expect(prisma.paymentDispute.updateMany).not.toHaveBeenCalled();
  });

  it('ignores a payload without a dispute id or an amount', async () => {
    await events.disputes.syncDispute({ status: 'needs_response' });
    await events.disputes.syncDispute({ id: 'dp_2' });

    expect(prisma.paymentDispute.createMany).not.toHaveBeenCalled();
  });
});
