import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AdminAuditStaffActionLog,
  CIRCLESFERA_HELPDESK_ORGANIZATION_ID,
  CircleSferaAccountCard,
  CircleSferaOrganizationScope,
  CircleSferaRequesterDirectory,
  CircleSferaRequesterNotifier,
  CircleSferaTeamChannel,
  HANDOVER_LOCK,
  ModerationHandover,
  PlanServiceLevel,
  StaffAgentDirectory,
  TeamAlertNotDelivered,
} from './circlesfera-helpdesk-host.js';

// CircleSfera's answers to what the Help Desk asks of its host.
describe('CircleSfera as the host of the Help Desk', () => {
  const prisma = {
    user: { findMany: vi.fn(), findUnique: vi.fn() },
    profile: { findFirst: vi.fn(), count: vi.fn() },
    platformSubscription: { count: vi.fn() },
    report: {
      create: vi.fn(),
      deleteMany: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
    $transaction: vi.fn(),
    $executeRaw: vi.fn(),
    adminAuditLog: { create: vi.fn() },
    adminIdentity: { findMany: vi.fn() },
  };

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('puts every request in the one organization its migration created', async () => {
    const { readFileSync } = await import('node:fs');
    const migration = readFileSync(
      new URL(
        '../../prisma/migrations/20261008220000_helpdesk_organization_and_messages/migration.sql',
        import.meta.url,
      ),
      'utf8',
    );

    expect(new CircleSferaOrganizationScope().current()).toBe(
      CIRCLESFERA_HELPDESK_ORGANIZATION_ID,
    );
    // The id in the code is the id the migration inserts.
    expect(migration).toContain(CIRCLESFERA_HELPDESK_ORGANIZATION_ID);
  });

  describe('requester directory', () => {
    const directory = new CircleSferaRequesterDirectory(prisma as never);

    it('describes a requester by the account and its first Profile', async () => {
      prisma.user.findMany.mockResolvedValue([
        {
          id: 'u-1',
          email: 'ana@example.com',
          profiles: [{ username: 'ana', avatar: null, fullName: 'Ana Ruiz' }],
        },
      ]);

      const found = await directory.describe(['u-1', 'u-gone']);

      expect(found.get('u-1')).toEqual({
        id: 'u-1',
        email: 'ana@example.com',
        profile: { username: 'ana', avatar: null, fullName: 'Ana Ruiz' },
      });
      expect(found.has('u-gone')).toBe(false);
    });

    it('asks the database nothing for an empty list', async () => {
      expect((await directory.describe([])).size).toBe(0);
      expect(prisma.user.findMany).not.toHaveBeenCalled();
    });
  });

  describe('account card', () => {
    const cards = new CircleSferaAccountCard(prisma as never);

    it('shows the plan and the standing of each Profile', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'u-1',
        isActive: true,
        createdAt: new Date('2026-01-01'),
        identityVerifiedAt: new Date('2026-02-01'),
        profiles: [
          {
            id: 'p-1',
            username: 'ana',
            accountType: 'CREATOR',
            verificationLevel: 'ELITE',
            isAccountBanned: false,
            suspendedUntil: new Date(Date.now() + 86_400_000),
          },
        ],
        platformSubscriptions: [
          {
            currentPeriodEnd: new Date('2026-11-01'),
            cancelAtPeriodEnd: false,
            plan: { name: 'Elite Creator' },
          },
        ],
      });

      const card = await cards.accountCard('u-1');

      expect(card).toMatchObject({
        userId: 'u-1',
        identityVerified: true,
        plan: { name: 'Elite Creator', cancelAtPeriodEnd: false },
        profiles: [{ username: 'ana', banned: false, suspended: true }],
      });
    });

    it('is empty when the account no longer exists', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      expect(await cards.accountCard('u-gone')).toBeNull();
    });
  });

  describe('handover to moderation', () => {
    const handover = new ModerationHandover(prisma as never);
    const ticket = {
      id: 't-1',
      requesterRef: 'u-1',
      subject: 'Someone is harassing me',
      message: 'It keeps happening.',
    };

    beforeEach(() => {
      prisma.$transaction.mockImplementation(
        (fn: (tx: typeof prisma) => unknown) => fn(prisma),
      );
    });

    /**
     * Reports kept in memory, and transactions that wait for each other at
     * the advisory lock as Postgres makes them wait: a transaction that
     * takes it holds it until it ends. Every read and write yields first, so
     * two calls without the lock would both look before either files.
     */
    function reportsWithLock() {
      type StoredReport = Record<string, unknown> & {
        id: string;
        status: string;
      };
      const reports: StoredReport[] = [];
      const locks: unknown[][] = [];
      const tick = () => new Promise((resolve) => setTimeout(resolve, 1));
      let held: Promise<void> = Promise.resolve();
      // Every field the lookup names must match, as Prisma's `where` does.
      prisma.report.findFirst.mockImplementation(
        async ({
          where: { status, ...fields },
        }: {
          where: Record<string, unknown> & { status: { in: string[] } };
        }) => {
          await tick();
          return (
            reports.find(
              (r) =>
                status.in.includes(r.status) &&
                Object.entries(fields).every(
                  ([field, value]) => (r[field] ?? null) === value,
                ),
            ) ?? null
          );
        },
      );
      prisma.report.create.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => {
          await tick();
          const report: StoredReport = {
            urgent: false,
            ...data,
            id: `r-${reports.length + 1}`,
            status: 'PENDING',
          };
          reports.push(report);
          return { id: report.id };
        },
      );
      prisma.$transaction.mockImplementation(
        async (fn: (tx: unknown) => Promise<unknown>) => {
          let release = () => {};
          const tx = {
            ...prisma,
            $executeRaw: async (_sql: unknown, ...values: unknown[]) => {
              locks.push(values);
              const before = held;
              held = new Promise<void>((resolve) => {
                release = resolve;
              });
              await before;
            },
          };
          try {
            return await fn(tx);
          } finally {
            release();
          }
        },
      );
      return { reports, locks };
    }

    it('files one case for a ticket asked twice at once, and answers both with it', async () => {
      prisma.profile.findFirst.mockResolvedValue({ id: 'p-1' });
      const { reports, locks } = reportsWithLock();

      const answers = await Promise.all([
        handover.open(ticket),
        handover.open(ticket),
      ]);

      expect(answers).toEqual([{ caseRef: 'r-1' }, { caseRef: 'r-1' }]);
      expect(reports).toHaveLength(1);
      // Locked on the ticket's own id, so other tickets do not wait.
      expect(locks).toEqual([
        [HANDOVER_LOCK, 't-1'],
        [HANDOVER_LOCK, 't-1'],
      ]);
    });

    it('answers a call sent again with the case still open, and files a new one once it is closed', async () => {
      prisma.profile.findFirst.mockResolvedValue({ id: 'p-1' });
      const { reports } = reportsWithLock();

      expect(await handover.open(ticket)).toEqual({ caseRef: 'r-1' });
      expect(await handover.open(ticket)).toEqual({ caseRef: 'r-1' });
      reports[0].status = 'REVIEWING';
      expect(await handover.open(ticket)).toEqual({ caseRef: 'r-1' });
      // Another ticket gets its own case.
      expect(await handover.open({ ...ticket, id: 't-2' })).toEqual({
        caseRef: 'r-2',
      });
      for (const closed of ['RESOLVED', 'REJECTED']) {
        reports[0].status = closed;
        reports.splice(2);
        expect(await handover.open(ticket)).toEqual({ caseRef: 'r-3' });
      }
    });

    it('never takes for the case a report someone filed about the service with the ticket as its target', async () => {
      prisma.profile.findFirst.mockResolvedValue({ id: 'p-1' });
      const { reports } = reportsWithLock();
      const handedOver = {
        reporterId: 'p-1',
        reason: 'OTHER',
        targetType: 'SYSTEM',
        targetId: 't-1',
        details: `Support ticket: ${ticket.subject}\n\n${ticket.message}`,
        urgent: false,
        status: 'PENDING',
      };
      // What a requester could file through the reports of the app; the
      // first is the case as the handover files it, in every field a
      // report's author can set, and is still not the case.
      const planted = [
        { ...handedOver, rightsHolder: null, workConcerned: null },
        { ...handedOver, reason: 'CSAM', urgent: true },
        { ...handedOver, details: 'Look at this first' },
        { ...handedOver, reporterId: 'p-other' },
        { ...handedOver, urgent: true },
        {
          ...handedOver,
          reason: 'INTELLECTUAL_PROPERTY',
          rightsHolder: 'Someone',
          workConcerned: 'A work',
        },
      ];
      reports.push(
        ...planted.map((report, index) => ({ ...report, id: `x-${index}` })),
      );

      expect(await handover.open(ticket)).toEqual({ caseRef: 'r-7' });
      expect(await handover.open(ticket)).toEqual({ caseRef: 'r-7' });
      expect(reports.at(-1)).toMatchObject({ ...handedOver, id: 'r-7' });
      expect(reports.at(-1)?.handoverTicketId).toBe('t-1');
    });

    it('files a report for the trust queues by the first Profile of the requester', async () => {
      prisma.profile.findFirst.mockResolvedValue({ id: 'p-1' });
      prisma.report.create.mockResolvedValue({ id: 'r-1' });

      expect(await handover.open(ticket)).toEqual({ caseRef: 'r-1' });
      expect(prisma.report.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            reporterId: 'p-1',
            reason: 'OTHER',
            targetType: 'SYSTEM',
            targetId: 't-1',
            details: expect.stringContaining(ticket.subject),
            handoverTicketId: 't-1',
          }),
        }),
      );
    });

    it('opens nothing when the requester has no Profile or no account', async () => {
      prisma.profile.findFirst.mockResolvedValue(null);

      expect(await handover.open(ticket)).toBeNull();
      expect(await handover.open({ ...ticket, requesterRef: null })).toBeNull();
      expect(prisma.report.create).not.toHaveBeenCalled();
    });

    it('takes back only a report of a ticket that nobody has started to review, and no ticket points at', async () => {
      await handover.withdraw('r-1');

      // The agent who lost the race to link a shared case never takes away
      // the case the winner linked.
      expect(prisma.report.deleteMany).toHaveBeenCalledWith({
        where: {
          id: 'r-1',
          targetType: 'SYSTEM',
          status: 'PENDING',
          supportTicket: { is: null },
        },
      });
    });

    it('says a case is pending while its report is pending or under review', async () => {
      prisma.report.findMany.mockResolvedValue([
        { id: 'r-1', status: 'PENDING' },
        { id: 'r-2', status: 'REVIEWING' },
        { id: 'r-3', status: 'RESOLVED' },
      ]);

      const cases = await handover.cases(['r-1', 'r-2', 'r-3']);

      expect([...cases.values()].map((c) => c.pending)).toEqual([
        true,
        true,
        false,
      ]);
    });
  });

  describe('telling the requester', () => {
    const email = {
      sendSupportReplyEmail: vi.fn(),
      sendSupportReminderEmail: vi.fn(),
      sendSupportUnmatchedEmail: vi.fn(),
      sendSupportGuestReceivedEmail: vi.fn(),
      sendSupportGuestReplyEmail: vi.fn(),
      sendSupportGuestReminderEmail: vi.fn(),
      // Records whether what it runs runs as usual, outside a caller that
      // must know its emails were queued.
      asUsual: vi.fn((act: () => unknown) => {
        asUsual = true;
        try {
          return act();
        } finally {
          asUsual = false;
        }
      }),
    };
    let asUsual = false;
    const emittedAsUsual: boolean[] = [];
    const eventEmitter = {
      emit: vi.fn(() => {
        emittedAsUsual.push(asUsual);
      }),
    };
    const notifier = new CircleSferaRequesterNotifier(
      email as never,
      email as never,
      prisma as never,
      eventEmitter as never,
    );
    const ticket = {
      id: 't-1',
      reference: 42,
      subject: 'Help',
      email: 'ana@example.com',
      requesterRef: 'u-1',
    };

    it('reminds by email, with the number of the request and the days left', async () => {
      await notifier.remind(ticket, 7);

      expect(email.sendSupportReminderEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'Help',
        42,
        't-1',
        7,
        undefined,
      );
    });

    it('tells a sender whose email matched no request, by email and nowhere else', async () => {
      await notifier.unmatchedSender('mallory@example.com');

      expect(email.sendSupportUnmatchedEmail).toHaveBeenCalledWith(
        'mallory@example.com',
      );
      expect(eventEmitter.emit).not.toHaveBeenCalled();
    });

    it('passes the address of the request on, so that both emails can be answered', async () => {
      prisma.profile.findFirst.mockResolvedValue(null);
      const replyTo = 'ticket+42.0123456789abcdef@reply.example.com';

      await notifier.answer({ ...ticket, replyTo }, 'Fixed.');
      await notifier.remind({ ...ticket, replyTo }, 7);

      expect(email.sendSupportReplyEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'Help',
        'Fixed.',
        't-1',
        replyTo,
      );
      expect(email.sendSupportReminderEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'Help',
        42,
        't-1',
        7,
        replyTo,
      );
    });

    it('sends the answer by email with the request it belongs to, and a notice in the app on their main Profile', async () => {
      prisma.profile.findFirst.mockResolvedValue({ id: 'p-1' });

      await notifier.answer(ticket, 'Fixed.');

      expect(email.sendSupportReplyEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'Help',
        'Fixed.',
        't-1',
        undefined,
      );
      expect(eventEmitter.emit).toHaveBeenCalledWith('notification.create', {
        recipientId: 'p-1',
        type: 'SYSTEM',
        notice: { key: 'support_answered', subject: 'Help' },
        targetType: 'support_ticket',
        targetId: 't-1',
      });
      // Its listeners' emails are never the answer's to fail for.
      expect(emittedAsUsual.at(-1)).toBe(true);
    });

    // With no account behind the ticket (sent without signing in, or the
    // account is gone) the page of the request cannot be opened: the email
    // carries the whole answer, and no notice is made in the app.
    it('sends the whole answer by email, and nothing else, when no account is behind the ticket', async () => {
      eventEmitter.emit.mockClear();
      email.sendSupportReplyEmail.mockClear();

      await notifier.answer(
        { ...ticket, requesterRef: null, locale: 'en' },
        'You can reset your password from the sign-in page.',
      );

      expect(email.sendSupportGuestReplyEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'en',
        42,
        'You can reset your password from the sign-in page.',
        undefined,
      );
      expect(email.sendSupportReplyEmail).not.toHaveBeenCalled();
      expect(prisma.profile.findFirst).not.toHaveBeenCalled();
      expect(eventEmitter.emit).not.toHaveBeenCalled();
    });

    it('answers in the default language a ticket with no account and no language, and passes its reply address on', async () => {
      const replyTo = 'ticket+42.0123456789abcdef@reply.example.com';

      await notifier.answer({ ...ticket, requesterRef: null, replyTo }, 'Ok.');

      expect(email.sendSupportGuestReplyEmail).toHaveBeenCalledWith(
        'ana@example.com',
        null,
        42,
        'Ok.',
        replyTo,
      );
    });

    it('reminds a requester with no account without the link to a page they cannot open', async () => {
      await notifier.remind({ ...ticket, requesterRef: null, locale: 'es' }, 7);

      expect(email.sendSupportGuestReminderEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'es',
        42,
        7,
        undefined,
      );
      expect(email.sendSupportReminderEmail).not.toHaveBeenCalled();
    });

    it('confirms a request sent without an account with its reference, in its language, and nothing it said', async () => {
      await notifier.guestReceived({
        address: 'ana@example.com',
        reference: 42,
        locale: 'en',
      });

      expect(email.sendSupportGuestReceivedEmail).toHaveBeenCalledWith(
        'ana@example.com',
        'en',
        42,
      );
      expect(eventEmitter.emit).not.toHaveBeenCalled();
    });

    it('does not fail an answer already stored and sent when its notice in the app cannot be made', async () => {
      eventEmitter.emit.mockClear();
      email.sendSupportReplyEmail.mockClear();
      prisma.profile.findFirst.mockRejectedValueOnce(new Error('db down'));

      await expect(notifier.answer(ticket, 'Fixed.')).resolves.toBeUndefined();

      expect(email.sendSupportReplyEmail).toHaveBeenCalledTimes(1);
      expect(eventEmitter.emit).not.toHaveBeenCalled();
    });

    it('never puts the text of the answer in the notice', async () => {
      eventEmitter.emit.mockClear();
      prisma.profile.findFirst.mockResolvedValue({ id: 'p-1' });

      await notifier.answer(ticket, 'A private detail.');

      expect(JSON.stringify(eventEmitter.emit.mock.calls)).not.toContain(
        'A private detail.',
      );
    });
  });

  describe('telling the team', () => {
    const eventEmitter = { emit: vi.fn() };
    const slack = {
      sendSupportAlert: vi.fn(),
      sendSupportReplyAlert: vi.fn(),
      sendSupportEmailInAlert: vi.fn(),
      sendSupportGuestCeilingAlert: vi.fn(),
      supportAlertsConfigured: true,
    };
    const channel = new CircleSferaTeamChannel(
      eventEmitter as never,
      slack as never,
    );

    it('announces a new ticket with the event the channel listens to', () => {
      const ticket = { id: 't-1' };

      channel.ticketOpened(ticket);

      expect(eventEmitter.emit).toHaveBeenCalledWith(
        'support.ticket_created',
        ticket,
      );
    });

    it('announces a reply of the requester in the same channel', async () => {
      const ticket = {
        id: 't-1',
        reference: 42,
        subject: 'Help',
        email: 'ana@example.com',
        requesterRef: 'u-1',
      };

      await channel.requesterReplied(ticket);

      expect(slack.sendSupportReplyAlert).toHaveBeenCalledWith(ticket);
    });

    it('passes the counts of email in trouble to the internal channel', async () => {
      const trouble = { noTicket: 7, senderMismatch: 4, stuck: 2 };

      await channel.emailInTrouble(trouble);

      expect(slack.sendSupportEmailInAlert).toHaveBeenCalledWith(trouble);
    });

    it('passes the ceiling reached by the form without an account to the internal channel', async () => {
      await channel.guestCeilingReached({ perHour: 60 });

      expect(slack.sendSupportGuestCeilingAlert).toHaveBeenCalledWith({
        perHour: 60,
      });
    });

    it('says whether the internal channel took the ceiling alert', async () => {
      slack.sendSupportGuestCeilingAlert.mockResolvedValueOnce(true);
      await expect(channel.guestCeilingReached({ perHour: 60 })).resolves.toBe(
        true,
      );

      slack.sendSupportGuestCeilingAlert.mockResolvedValueOnce(false);
      await expect(channel.guestCeilingReached({ perHour: 60 })).resolves.toBe(
        false,
      );
    });

    describe('for a caller that sends again what was not delivered', () => {
      const ticket = {
        id: 't-1',
        reference: 42,
        subject: 'Help',
        email: 'ana@example.com',
        requesterRef: 'u-1',
      };
      const trouble = { noTicket: 7, senderMismatch: 4, stuck: 2 };
      const alerts = [
        [
          'a new ticket',
          slack.sendSupportAlert,
          () => channel.ticketOpenedDelivered({ id: 't-1', reference: 42 }),
          { id: 't-1', reference: 42 },
        ],
        [
          'a reply of the requester',
          slack.sendSupportReplyAlert,
          () => channel.requesterRepliedDelivered(ticket),
          ticket,
        ],
        [
          'email in trouble',
          slack.sendSupportEmailInAlert,
          () => channel.emailInTroubleDelivered(trouble),
          trouble,
        ],
      ] as const;

      afterEach(() => {
        slack.supportAlertsConfigured = true;
      });

      it.each(alerts)(
        'waits for Slack to take %s, not for an event',
        async (_label, send, deliver, sent) => {
          send.mockResolvedValueOnce(true);

          await expect(deliver()).resolves.toBeUndefined();

          expect(send).toHaveBeenCalledWith(sent);
          expect(eventEmitter.emit).not.toHaveBeenCalled();
        },
      );

      it.each(alerts)(
        'fails when %s did not reach Slack, saying nothing of it',
        async (_label, send, deliver) => {
          send.mockResolvedValueOnce(false);

          const failure = await deliver().catch((error: unknown) => error);

          expect(failure).toBeInstanceOf(TeamAlertNotDelivered);
          expect(String(failure)).not.toMatch(/ana@example|Help|t-1/);
        },
      );

      it.each(alerts)(
        'takes %s as done when there is no support channel to send it to',
        async (_label, send, deliver) => {
          slack.supportAlertsConfigured = false;
          send.mockResolvedValueOnce(false);

          await expect(deliver()).resolves.toBeUndefined();
        },
      );
    });
  });

  it('records what an agent did in the staff audit log', async () => {
    await new AdminAuditStaffActionLog(prisma as never).record(
      'admin-1',
      't-1',
      'Updated ticket t-1',
    );

    expect(prisma.adminAuditLog.create).toHaveBeenCalledWith({
      data: {
        adminId: 'admin-1',
        action: 'MANUAL_OVERRIDE',
        targetType: 'support_ticket',
        targetId: 't-1',
        details: 'Updated ticket t-1',
      },
    });
  });

  describe('the agents', () => {
    const directory = new StaffAgentDirectory(prisma as never);

    it('names staff identities by their display name, and leaves out the ones that are gone', async () => {
      prisma.adminIdentity.findMany.mockResolvedValue([
        { id: 'admin-1', displayName: 'Ana' },
      ]);

      const names = await directory.describe(['admin-1', 'admin-gone']);

      expect(prisma.adminIdentity.findMany).toHaveBeenCalledWith({
        where: { id: { in: ['admin-1', 'admin-gone'] } },
        select: { id: true, displayName: true },
      });
      expect([...names]).toEqual([['admin-1', 'Ana']]);
    });

    it('offers only active staff whose roles let them answer support', async () => {
      prisma.adminIdentity.findMany.mockResolvedValue([
        { id: 'admin-1', displayName: 'Ana' },
      ]);

      expect(await directory.assignable()).toEqual([
        { ref: 'admin-1', name: 'Ana' },
      ]);

      const { where } = prisma.adminIdentity.findMany.mock.calls[0][0];
      expect(where.status).toBe('ACTIVE');
      // Nobody whose access has run out.
      expect(where.OR).toEqual([
        { accessExpiresAt: null },
        { accessExpiresAt: { gt: expect.any(Date) } },
      ]);
      expect(where.roles.some.role.OR).toEqual([
        { name: 'SUPER_ADMIN' },
        {
          permissions: {
            some: {
              permission: { key: { in: ['support', 'admins.manage'] } },
            },
          },
        },
      ]);
    });
  });

  describe('who has preference', () => {
    const levels = new PlanServiceLevel(prisma as never);

    it('is a requester with any Profile on a plan with priority support that still gives it, a trial or a renewal being tried again included', async () => {
      prisma.platformSubscription.count.mockResolvedValue(1);

      expect(await levels.levelOf('u-1')).toBe('PRIORITY');
      expect(prisma.platformSubscription.count).toHaveBeenCalledWith({
        where: {
          status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] },
          plan: { features: { has: 'priority_support' } },
          OR: [{ userId: 'u-1' }, { profile: { userId: 'u-1' } }],
        },
      });
    });

    it('is not a requester whose plans give the badge only, or who has none', async () => {
      prisma.platformSubscription.count.mockResolvedValue(0);

      expect(await levels.levelOf('u-2')).toBe('STANDARD');
      // The badge level is never read: the Verified plan gives the same one
      // as Premium without priority support.
      expect(prisma.profile.count).not.toHaveBeenCalled();
    });
  });

  it('records what staff did to an article apart from what they did to a ticket', async () => {
    const log = new AdminAuditStaffActionLog(prisma as never);

    await log.record('admin-1', 'a-1', 'Published article refunds', 'article');
    await log.record('admin-1', 't-1', 'Answered ticket t-1');

    const targets = prisma.adminAuditLog.create.mock.calls.map(
      (call) => call[0].data.targetType,
    );
    expect(targets).toEqual(['helpdesk_article', 'support_ticket']);
  });
});
