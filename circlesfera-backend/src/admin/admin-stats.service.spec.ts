import { describe, expect, it, vi } from 'vitest';
import { AdminStatsService } from './admin-stats.service.js';

const realAccount = { isTestAccount: false };
const realContent = { profile: { user: realAccount } };

function build() {
  const count = () => vi.fn().mockResolvedValue(0);
  const prisma = {
    user: { count: count(), findMany: vi.fn().mockResolvedValue([]) },
    post: { count: count(), findMany: vi.fn().mockResolvedValue([]) },
    story: { count: count(), findMany: vi.fn().mockResolvedValue([]) },
    report: { count: count(), findMany: vi.fn().mockResolvedValue([]) },
    like: { count: count() },
    comment: { count: count() },
    adminAuditLog: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const cache = {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn(),
  };
  const service = new AdminStatsService(prisma as never, cache as never);
  return { service, prisma };
}

describe('AdminStatsService excludes Test Accounts', () => {
  it('counts only real accounts and their content on the dashboard', async () => {
    const { service, prisma } = build();

    await service.getDashboardStats();

    expect(prisma.user.count).toHaveBeenCalledWith({ where: realAccount });
    expect(prisma.user.count).toHaveBeenCalledWith({
      where: { ...realAccount, isActive: true },
    });
    expect(prisma.post.count).toHaveBeenCalledWith({ where: realContent });
  });

  it('applies the same exclusion to every enhanced metric', async () => {
    const { service, prisma } = build();

    await service.getEnhancedStats();

    for (const call of prisma.user.count.mock.calls) {
      expect(call[0].where).toMatchObject(realAccount);
    }
    for (const delegate of [
      prisma.post.count,
      prisma.story.count,
      prisma.like.count,
      prisma.comment.count,
    ]) {
      for (const call of delegate.mock.calls) {
        expect(call[0].where).toMatchObject(realContent);
      }
    }
  });

  it('charts only real accounts and their content', async () => {
    const { service, prisma } = build();

    await service.getActivityChart(7);

    expect(prisma.user.findMany.mock.calls[0][0].where).toMatchObject(
      realAccount,
    );
    expect(prisma.post.findMany.mock.calls[0][0].where).toMatchObject(
      realContent,
    );
    expect(prisma.story.findMany.mock.calls[0][0].where).toMatchObject(
      realContent,
    );
  });
});

describe('AdminStatsService monetization tiers', () => {
  it('tells each plan by what it includes, those no longer sold too', async () => {
    const { service, prisma } = build();
    const plan = (name: string, priceCents: number, features: string[]) => ({
      plan: { name, priceCents, features },
    });
    const badge = 'verified_badge';
    const support = 'priority_support';
    const elite = [badge, support, 'no_promoted_content', 'advanced_analytics'];
    (prisma as Record<string, unknown>).platformSubscription = {
      findMany: vi
        .fn()
        .mockResolvedValue([
          plan('Plus', 399, [badge, 'no_promoted_content', 'profile_colour']),
          plan('Creator', 1499, [...elite, 'studio_pro']),
          plan('Verified', 499, [badge]),
          plan('Premium', 999, [badge, support]),
          plan('Verified', 999, [badge, support]),
          plan('Elite Creator', 1999, elite),
          plan('Business', 4999, [...elite, 'team_access']),
          plan('Edits Studio Pro', 799, ['studio_pro']),
        ]),
      count: vi.fn().mockResolvedValue(0),
    };

    const result = await service.getMonetizationAnalytics();

    expect(result.tierDistribution).toEqual({
      PLUS: 1,
      // Creator and the Elite Creator before it.
      ELITE: 2,
      BUSINESS: 1,
      VERIFIED: 1,
      PREMIUM: 2,
      // The add-on counts on its own; Creator and Business include it too.
      STUDIO_PRO: 1,
    });
  });
});

describe('AdminStatsService: the audit log by staff member and by account', () => {
  it('asks for exactly what a staff member did and what was done to an account', async () => {
    const prisma = {
      adminAuditLog: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'l1',
            action: 'BAN_USER',
            targetType: 'user',
            targetId: 'account-1',
            details: null,
            createdAt: new Date('2026-03-10T11:00:00Z'),
            adminId: 'staff-1',
            admin: { displayName: 'Ana Staff', email: 'ana@staff.test' },
          },
        ]),
        count: vi.fn().mockResolvedValue(1),
      },
    };
    const service = new AdminStatsService(prisma as never, {} as never);

    const page = await service.getAuditLogs(1, 20, {
      adminId: 'staff-1',
      targetId: 'account-1',
      action: 'BAN_USER',
    });

    const where = {
      adminId: 'staff-1',
      targetId: 'account-1',
      action: 'BAN_USER',
    };
    expect(prisma.adminAuditLog.findMany.mock.calls[0][0].where).toEqual(where);
    expect(prisma.adminAuditLog.count).toHaveBeenCalledWith({ where });
    expect(page.data[0]).toMatchObject({
      adminId: 'staff-1',
      adminUsername: 'Ana Staff',
      targetId: 'account-1',
    });
  });

  it('asks for the whole log when no filter is given', async () => {
    const prisma = {
      adminAuditLog: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
      },
    };
    const service = new AdminStatsService(prisma as never, {} as never);

    await service.getAuditLogs();

    expect(prisma.adminAuditLog.findMany.mock.calls[0][0].where).toEqual({});
  });
});

describe('AdminStatsService: the week of the Backoffice home', () => {
  const counted = () => {
    const count = vi.fn(
      async ({ where }: { where: Record<string, { lt?: Date }> }) =>
        Object.values(where)[0].lt ? 1 : 3,
    );
    return { count };
  };
  const build = () => {
    const prisma = {
      platformSubscription: counted(),
      paymentDispute: counted(),
      supportTicket: counted(),
      promotion: counted(),
    };
    return {
      prisma,
      service: new AdminStatsService(prisma as never, {} as never),
    };
  };

  it('counts what came in the last seven days against the seven before', async () => {
    const { service, prisma } = build();

    const week = await service.getOverviewWeek({
      payments: true,
      support: true,
      promotions: true,
    });

    const pair = { current: 3, previous: 1 };
    expect(week).toEqual({
      subscriptions: pair,
      disputes: pair,
      tickets: pair,
      promotions: pair,
    });
    // A dispute is dated by the day it was opened, not the day it was stored.
    expect(
      Object.keys(prisma.paymentDispute.count.mock.calls[0][0].where),
    ).toEqual(['openedAt']);
    const [current, previous] = prisma.supportTicket.count.mock.calls.map(
      ([arg]) => arg.where.createdAt as { gte: Date; lt?: Date },
    );
    const day = 24 * 60 * 60 * 1000;
    expect(current.lt).toBeUndefined();
    expect(previous.lt?.getTime()).toBe(current.gte.getTime());
    expect(current.gte.getTime() - previous.gte.getTime()).toBe(7 * day);
  });

  it('asks for and answers only the parts the staff member may see', async () => {
    const { service, prisma } = build();

    const week = await service.getOverviewWeek({
      payments: false,
      support: true,
      promotions: false,
    });

    expect(week).toEqual({
      subscriptions: undefined,
      disputes: undefined,
      tickets: { current: 3, previous: 1 },
      promotions: undefined,
    });
    expect(prisma.platformSubscription.count).not.toHaveBeenCalled();
    expect(prisma.paymentDispute.count).not.toHaveBeenCalled();
    expect(prisma.promotion.count).not.toHaveBeenCalled();
  });
});

describe('AdminStatsService: the audit log as a file', () => {
  const entry = (over: object = {}) => ({
    id: 'l1',
    action: 'BAN_USER',
    targetType: 'user',
    targetId: 'account-1',
    details: 'spam ring',
    createdAt: new Date('2026-03-10T11:00:00Z'),
    adminId: 'staff-1',
    admin: { displayName: 'Ana Staff', email: 'ana@staff.test' },
    ...over,
  });
  const build = (rows: object[]) => {
    const prisma = {
      adminAuditLog: {
        findMany: vi.fn().mockResolvedValue(rows),
        create: vi.fn().mockResolvedValue({}),
      },
    };
    return {
      prisma,
      service: new AdminStatsService(prisma as never, {} as never),
    };
  };

  it('writes one line per entry, newest first, with the filters of the list', async () => {
    const { service, prisma } = build([
      entry(),
      entry({ details: null, admin: { displayName: '', email: 'e@s.test' } }),
      entry({ admin: null }),
    ]);

    const csv = await service.exportAuditLogsCSV('staff-9', {
      adminId: 'staff-1',
      targetId: 'account-1',
    });

    expect(csv.split('\n')).toEqual([
      'Date,Staff member,Action,Kind,Target,Details',
      '"2026-03-10T11:00:00.000Z","Ana Staff","BAN_USER","user","account-1","spam ring"',
      '"2026-03-10T11:00:00.000Z","e@s.test","BAN_USER","user","account-1",""',
      '"2026-03-10T11:00:00.000Z","","BAN_USER","user","account-1","spam ring"',
    ]);
    expect(prisma.adminAuditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { adminId: 'staff-1', targetId: 'account-1' },
        orderBy: { createdAt: 'desc' },
        take: 10_000,
      }),
    );
  });

  it('writes the export itself in the log, with how many entries left', async () => {
    const { service, prisma } = build([entry(), entry()]);

    await service.exportAuditLogsCSV('staff-9');

    expect(prisma.adminAuditLog.create).toHaveBeenCalledWith({
      data: {
        adminId: 'staff-9',
        action: 'MANUAL_OVERRIDE',
        targetType: 'audit_log',
        targetId: 'export',
        details: 'Exported 2 entries',
      },
    });
  });

  it('keeps a quote inside its cell and never lets a cell be read as a formula', async () => {
    const { service } = build([
      entry({ details: 'said "no", twice' }),
      entry({ details: '=HYPERLINK("http://evil.test")' }),
      entry({ details: '+1 -2 @x' }),
    ]);

    const lines = (await service.exportAuditLogsCSV('staff-9')).split('\n');

    expect(lines[1]).toContain('"said ""no"", twice"');
    expect(lines[2]).toContain('"\'=HYPERLINK(""http://evil.test"")"');
    expect(lines[3]).toContain('"\'+1 -2 @x"');
  });
});

describe('AdminStatsService: the transactions by state', () => {
  it('lists the payments held by an open dispute, and ignores a state that does not exist', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const count = vi.fn().mockResolvedValue(0);
    const service = new AdminStatsService(
      { transaction: { findMany, count } } as never,
      { get: vi.fn(), set: vi.fn() } as never,
    );

    await service.getTransactions(1, 20, 'DISPUTED');
    await service.getTransactions(1, 20, 'LOST');

    expect(count).toHaveBeenNthCalledWith(1, {
      where: { status: 'DISPUTED' },
    });
    expect(count).toHaveBeenNthCalledWith(2, { where: {} });
  });
});
