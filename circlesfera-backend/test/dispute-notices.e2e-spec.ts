import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { paymentEventServices } from '../src/payments/testing/payment-event-services.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { uniqueSuffix } from './utils/unique-id.js';

// The notices of a dispute against the real database: the provider may send
// several at once, and a mocked database cannot see two writes meet.
describe('Notices of a dispute that arrive at once (e2e)', () => {
  const prisma = new PrismaService(process.env.DATABASE_URL ?? '');
  const { disputes } = paymentEventServices(prisma);
  const stripeDisputeId = `dp_${uniqueSuffix()}`;
  const notice = (status: string) => ({
    id: stripeDisputeId,
    amount: 1999,
    currency: 'eur',
    reason: 'fraudulent',
    status,
    created: 1_790_000_000,
  });
  const ofThis = { where: { stripeDisputeId } };

  beforeAll(() => prisma.$connect());
  afterEach(() => prisma.paymentDispute.deleteMany(ofThis));
  afterAll(() => prisma.$disconnect());

  it('leave one dispute, and none of them fails', async () => {
    for (let round = 0; round < 10; round++) {
      await Promise.all(
        Array.from({ length: 6 }, () =>
          disputes.syncDispute(notice('needs_response')),
        ),
      );

      const kept = await prisma.paymentDispute.findMany(ofThis);
      expect(kept).toHaveLength(1);
      expect(kept[0]).toMatchObject({
        status: 'needs_response',
        amountCents: 1999,
      });
      await prisma.paymentDispute.deleteMany(ofThis);
    }
  });

  it('leave it closed when one of them closes it', async () => {
    for (let round = 0; round < 10; round++) {
      await Promise.all(
        ['needs_response', 'lost', 'under_review', 'lost'].map((status) =>
          disputes.syncDispute(notice(status)),
        ),
      );

      const kept = await prisma.paymentDispute.findMany(ofThis);
      expect(kept).toHaveLength(1);
      expect(kept[0].status).toBe('lost');
      expect(kept[0].closedAt).toBeInstanceOf(Date);
      await prisma.paymentDispute.deleteMany(ofThis);
    }
  });
});
