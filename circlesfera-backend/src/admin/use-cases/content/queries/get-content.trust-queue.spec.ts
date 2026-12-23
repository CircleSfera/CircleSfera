import { expect, it, vi } from 'vitest';
import { GetContentQuery } from './get-content.query.js';

it('the time staff take to decide appeals leaves out those that closed by themselves', async () => {
  const hour = 3_600_000;
  const closed = (status: string, hours: number) => ({
    status,
    createdAt: new Date(0),
    resolvedAt: new Date(hours * hour),
  });
  const all = [
    closed('APPROVED', 2),
    closed('REJECTED', 4),
    closed('WITHDRAWN', 400),
  ];
  const none = {
    findMany: vi.fn().mockResolvedValue([]),
    count: vi.fn().mockResolvedValue(0),
  };
  const appeal = {
    count: none.count,
    findMany: vi.fn(async ({ where }) =>
      where.status === 'PENDING'
        ? []
        : all.filter(({ status }) => where.status?.in.includes(status) ?? true),
    ),
  };
  const query = new GetContentQuery(
    { report: none, riskCase: none, appeal } as never,
    {
      openTickets: async () => ({ tickets: [], total: 0 }),
      resolutionTimesSince: async () => [],
    } as never,
  );
  const { appealMttr } = await query.getTrustQueue();
  expect(appealMttr).toMatchObject({
    resolvedCount: 2,
    medianMs: 3 * hour,
  });
});
