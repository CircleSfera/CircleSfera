import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRedis } from '../common/testing/fake-redis.js';
import { HelpdeskStore } from './helpdesk.store.js';
import { HelpdeskDataPort } from './helpdesk-data.port.js';
import {
  GUEST_TICKETS_PER_ADDRESS_PER_HOUR,
  HelpdeskGuestLimit,
} from './helpdesk-guest-limit.js';
import { HelpdeskInboundService } from './helpdesk-inbound.service.js';
import { HelpdeskRequestsService } from './helpdesk-requests.service.js';
import { HelpdeskTicketChanges } from './helpdesk-ticket-changes.js';
import { HelpdeskTicketUpkeep } from './helpdesk-ticket-upkeep.js';
import { HelpdeskTicketsService } from './helpdesk-tickets.service.js';
import { InMemoryHelpdeskDb } from './testing/in-memory-helpdesk-db.js';
import { ticketServices } from './testing/ticket-services.js';

// Two organizations on one database. Every operation of the Help Desk, the
// ones behind each route and the ones the rest of the product may ask, is
// run as the second organization and must neither return nor change
// anything of the first. The same person writes to both, so the person
// alone cannot be what keeps them apart.
describe('Help Desk: isolation between two organizations', () => {
  const FAR_FUTURE = new Date('2100-01-01T00:00:00Z');
  const EPOCH = new Date(0);

  let db: InMemoryHelpdeskDb;
  let current: 'org-a' | 'org-b';
  let store: HelpdeskStore;
  let requests: HelpdeskRequestsService;
  let tickets: HelpdeskTicketsService;
  let upkeep: HelpdeskTicketUpkeep;
  let port: HelpdeskDataPort;
  let inbound: HelpdeskInboundService;
  let guestLimit: HelpdeskGuestLimit;
  const handover = {
    open: vi.fn(),
    withdraw: vi.fn(),
    cases: vi.fn(),
  };
  const notifier = {
    answer: vi.fn(),
    remind: vi.fn(),
    unmatchedSender: vi.fn(),
    guestReceived: vi.fn(),
  };
  const accountCards = { accountCard: vi.fn() };
  // The agents of the host: the same for whoever asks.
  const agents = {
    describe: vi.fn(),
    assignable: vi.fn(),
  };

  // What belongs to the first organization, by name.
  let a: {
    open: string;
    shared: string;
    solved: string;
    handed: string;
    waiting: string;
    reminded: string;
    keptEmail: string;
  };
  const sameEmail = {
    messageId: '<same@mail.example.com>',
    // Not the requester of the ticket with that number: it stays a kept
    // email and writes nothing.
    from: 'someone@else.example.com',
    to: ['ticket+1.0123456789abcdef@reply.example.com'],
    subject: 'Re: Help',
    text: 'An answer by email',
  };
  const emailOfA = () => db.inboundEmails.find((e) => e.id === a.keptEmail);

  const as = (organization: 'org-a' | 'org-b') => {
    current = organization;
  };
  const ticket = (id: string) => db.tickets.find((t) => t.id === id);
  const snapshot = () =>
    JSON.stringify({
      tickets: db.tickets.filter((t) => t.organizationId === 'org-a'),
      events: db.events.filter((e) =>
        Object.values(a).includes(e.ticketId as string),
      ),
      messages: db.messages.filter((m) =>
        Object.values(a).includes(m.ticketId as string),
      ),
      inboundEmails: db.inboundEmails.filter(
        (e) => e.organizationId === 'org-a',
      ),
      ratings: db.ratings.filter((r) => r.organizationId === 'org-a'),
    });
  const idsOf = (rows: { id?: unknown }[]) => rows.map((row) => row.id);
  const ofOrgA = (id: unknown) =>
    db.tickets.some((t) => t.id === id && t.organizationId === 'org-a');

  const open = async (requester: string, subject: string) =>
    (
      await requests.createTicket({
        email: `${requester}@example.com`,
        subject,
        message: `${subject}: first message`,
        userId: requester,
      })
    ).ticketId;

  beforeEach(async () => {
    vi.resetAllMocks();
    db = new InMemoryHelpdeskDb();
    store = new HelpdeskStore(db as never, { current: () => current });
    guestLimit = new HelpdeskGuestLimit(
      new FakeRedis() as never,
      { current: () => current },
      {
        ticketOpened: vi.fn(),
        requesterReplied: vi.fn(),
        emailInTrouble: vi.fn(),
        guestCeilingReached: vi.fn(),
      },
    );
    handover.cases.mockImplementation(
      async (refs: string[]) =>
        new Map(
          refs.map((ref) => [
            ref,
            { id: ref, status: 'RESOLVED', pending: false },
          ]),
        ),
    );
    handover.open.mockResolvedValue({ caseRef: 'case-new' });
    agents.describe.mockResolvedValue(new Map());
    agents.assignable.mockResolvedValue([
      { ref: 'agent-a', name: 'A' },
      { ref: 'agent-b', name: 'B' },
    ]);
    accountCards.accountCard.mockResolvedValue({ plan: 'secret of org a' });
    ({ requests, tickets, upkeep } = ticketServices(
      store,
      { describe: vi.fn().mockResolvedValue(new Map()) },
      accountCards,
      handover,
      notifier,
      {
        ticketOpened: vi.fn(),
        requesterReplied: vi.fn().mockResolvedValue(undefined),
        emailInTrouble: vi.fn(),
        guestCeilingReached: vi.fn(),
      },
      { record: vi.fn() },
      agents,
      { for: () => undefined } as never,
      { levelOf: async () => 'STANDARD' as const },
      guestLimit,
    ));
    inbound = new HelpdeskInboundService(
      store,
      {
        enabled: true,
        isReplyDomain: (address: string) =>
          address.endsWith('@reply.example.com'),
        // Every address is signed for whatever ticket has its number, so
        // that only the organization keeps the two apart.
        referenceIn: (address: string) => {
          const found = /^ticket\+(\d+)\./.exec(address);
          return found ? { reference: Number(found[1]), signature: 'x' } : null;
        },
        signed: () => true,
      } as never,
      requests,
      notifier,
      {
        ticketOpened: vi.fn(),
        requesterReplied: vi.fn(),
        emailInTrouble: vi.fn(),
        guestCeilingReached: vi.fn(),
      },
    );
    port = new HelpdeskDataPort(store, {
      get: (wanted: unknown) =>
        new Map<unknown, unknown>([
          [HelpdeskInboundService, inbound],
          [HelpdeskRequestsService, requests],
          [HelpdeskTicketsService, tickets],
        ]).get(wanted),
    } as never);

    as('org-a');
    a = {
      open: await open('ana', 'A open'),
      shared: await open('shared', 'A of the shared person'),
      solved: await open('ana', 'A solved long ago'),
      handed: await open('ana', 'A with another team'),
      waiting: await open('ana', 'A waiting for its requester'),
      reminded: await open('ana', 'A reminded long ago'),
      keptEmail: '',
    };
    a.keptEmail = (await port.receiveEmail(sameEmail)).id;
    // The first organization used up what the shared address may send it
    // without an account; the second still counts its own.
    for (let i = 0; i < GUEST_TICKETS_PER_ADDRESS_PER_HOUR; i++) {
      await guestLimit.admit('shared@example.com');
    }
    await tickets.addMessage('agent-a', a.open, {
      body: 'internal note of org a',
      visibility: 'INTERNAL',
    });
    // A change, so that the ticket has a history.
    await tickets.updateTicket('agent-a', a.open, { priority: 'HIGH' });
    Object.assign(ticket(a.solved) as object, {
      status: 'RESOLVED',
      resolvedAt: new Date('2025-01-01T00:00:00Z'),
    });
    Object.assign(ticket(a.handed) as object, {
      status: 'ESCALATED',
      escalatedReportId: 'case-a',
    });
    Object.assign(ticket(a.waiting) as object, { status: 'WAITING' });
    Object.assign(ticket(a.reminded) as object, {
      status: 'WAITING',
      waitingRemindedAt: new Date('2025-01-01T00:00:00Z'),
    });

    as('org-b');
    await open('bea', 'B open');
    await open('shared', 'B of the shared person');
    const solvedB = await open('bea', 'B solved long ago');
    Object.assign(ticket(solvedB) as object, {
      status: 'RESOLVED',
      resolvedAt: new Date('2025-01-01T00:00:00Z'),
    });
    vi.clearAllMocks();
  });

  // Every public operation, run as the second organization. `leak` says
  // what would show that something of the first one came back.
  const operations: Record<
    string,
    () => Promise<{ leaked: boolean; note?: string }>
  > = {
    // --- behind the agent routes ---
    listTickets: async () => {
      const { data } = await tickets.listTickets(1, 100);
      return { leaked: data.length !== 3 || idsOf(data).some(ofOrgA) };
    },
    getTicket: async () => ({
      leaked: await tickets.getTicket(a.open).then(
        () => true,
        (error) => error.status !== 404,
      ),
    }),
    addMessage: async () => ({
      leaked: await tickets
        .addMessage('agent-b', a.open, { body: 'hello', visibility: 'PUBLIC' })
        .then(
          () => true,
          (error) => error.status !== 404,
        ),
    }),
    updateTicket: async () => ({
      leaked: await tickets
        .updateTicket('agent-b', a.open, { status: 'CLOSED' })
        .then(
          () => true,
          (error) => error.status !== 404,
        ),
    }),
    handOver: async () => {
      const refused = await tickets.handOver('agent-b', a.open).then(
        () => false,
        (error) => error.status === 404,
      );
      return { leaked: !refused || handover.open.mock.calls.length > 0 };
    },
    accountCard: async () => {
      const refused = await tickets.accountCard(a.open).then(
        () => false,
        (error) => error.status === 404,
      );
      return {
        leaked: !refused || accountCards.accountCard.mock.calls.length > 0,
      };
    },
    assign: async () => ({
      leaked: await tickets
        .assign({ ref: 'agent-b', canManage: true }, a.open, 'agent-b')
        .then(
          () => true,
          (error) => error.status !== 404,
        ),
    }),
    // Agents belong to the host, not to an organization: nothing of a
    // ticket is read to list them.
    assignableAgents: async () => ({
      leaked: (await tickets.assignableAgents()).length !== 2,
    }),
    answerFromTeamChannel: async () => ({
      leaked:
        (await tickets.answerFromTeamChannel(a.open, 'hello', 'agent-b')) ||
        notifier.answer.mock.calls.length > 0,
    }),

    // --- behind the requester routes, as the person both share ---
    createTicket: async () => {
      const id = await open('shared', 'another of B');
      return { leaked: ticket(id)?.organizationId !== 'org-b' };
    },
    listMyTickets: async () => {
      const { data } = await requests.listMyTickets('shared', 1, 100);
      return { leaked: data.length !== 1 || idsOf(data).some(ofOrgA) };
    },
    // --- behind the support form without a session ---
    createGuestTicket: async () => {
      const { reference } = await requests.createGuestTicket({
        email: 'shared@example.com',
        subject: 'B without an account',
        message: 'Written without signing in',
      });
      const opened = db.tickets.find((t) => t.reference === reference);
      return {
        leaked: opened?.organizationId !== 'org-b' || opened?.userId !== null,
      };
    },
    getMyTicket: async () => ({
      leaked: await requests.getMyTicket('shared', a.shared).then(
        () => true,
        (error) => error.status !== 404,
      ),
    }),
    replyToMyTicket: async () => ({
      leaked: await requests
        .replyToMyTicket('shared', a.shared, { body: 'hello' })
        .then(
          () => true,
          (error) => error.status !== 404,
        ),
    }),

    rateMyTicket: async () => ({
      leaked: await requests
        .rateMyTicket('shared', a.shared, { score: 'BAD' })
        .then(
          () => true,
          (error) => error.status !== 404,
        ),
    }),
    // An answer by email for a ticket of the first organization, arriving
    // at the second: there is no such ticket there.
    replyByEmail: async () => ({
      leaked: (await requests.replyByEmail(a.open, 'hello')) !== null,
    }),
    addSystemNote: async () => ({
      leaked: await requests.addSystemNote(a.open, 'note').then(
        () => true,
        (error) => error.code !== 'P2025',
      ),
    }),

    // --- on a schedule ---
    closeSolvedTickets: async () => {
      const closed = await upkeep.closeSolvedTickets();
      return {
        leaked: closed !== 1 || ticket(a.solved)?.status !== 'RESOLVED',
      };
    },
    remindWaitingTickets: async () => ({
      leaked:
        (await upkeep.remindWaitingTickets()) !== 0 ||
        notifier.remind.mock.calls.length !== 0,
    }),
    solveUnansweredTickets: async () => ({
      leaked: (await upkeep.solveUnansweredTickets()) !== 0,
    }),
    returnDecidedHandovers: async () => ({
      leaked:
        (await upkeep.returnDecidedHandovers()) !== 0 ||
        ticket(a.handed)?.status !== 'ESCALATED',
    }),

    // --- what the rest of the product may ask ---
    // A setting of the installation, not data of an organization.
    emailInEnabled: async () => ({ leaked: port.emailInEnabled() !== true }),
    // The same email, by its Message-ID, is a different email in each
    // organization: the second one keeps its own and deletes only its own.
    receiveEmail: async () => {
      const { id, kept } = await port.receiveEmail(sameEmail);
      const deleted = await inbound.deleteOld(-1);
      return {
        leaked: !kept || id === a.keptEmail || deleted !== 1 || !emailOfA(),
      };
    },
    openGuestTicket: async () => {
      const { reference } = await port.openGuestTicket({
        email: 'shared@example.com',
        subject: 'B without an account, through the port',
        message: 'Written without signing in',
      });
      const opened = db.tickets.find((t) => t.reference === reference);
      return { leaked: opened?.organizationId !== 'org-b' };
    },
    exportForRequester: async () => {
      const rows = await port.exportForRequester('shared');
      return { leaked: rows.length !== 1 || idsOf(rows).some(ofOrgA) };
    },
    deleteEndedBefore: async () => {
      const { count } = await port.deleteEndedBefore(FAR_FUTURE);
      return { leaked: count !== 1 || !ticket(a.solved) };
    },
    ticketFactsSince: async () => {
      const rows = await port.ticketFactsSince(EPOCH);
      return { leaked: rows.length !== 3 || idsOf(rows).some(ofOrgA) };
    },
    openTickets: async () => {
      const { tickets: rows, total } = await port.openTickets(100);
      return { leaked: total !== 2 || idsOf(rows).some(ofOrgA) };
    },
    resolutionTimesSince: async () => ({
      leaked: (await port.resolutionTimesSince(EPOCH, 100)).length !== 1,
    }),
  };

  it.each(Object.keys(operations))(
    '%s: nothing of the first organization is returned or changed',
    async (name) => {
      as('org-b');
      const before = snapshot();

      const { leaked } = await operations[name]();

      expect(leaked).toBe(false);
      expect(snapshot()).toBe(before);
    },
  );

  // The service looks a ticket up before it reads its messages or changes
  // it, so those two are also guarded one level up. The store is asked
  // directly here: it must hold on its own.
  it('the store refuses to change a ticket of the first organization, or read its messages or its history', async () => {
    as('org-b');
    const before = snapshot();

    await expect(
      store.updateTicket(a.open, { status: 'CLOSED' }),
    ).rejects.toMatchObject({ code: 'P2025' });
    await expect(
      store.updateTicket(
        a.open,
        {},
        {
          authorKind: 'AGENT',
          authorRef: 'agent-b',
          visibility: 'PUBLIC',
          body: 'x',
        },
      ),
    ).rejects.toMatchObject({ code: 'P2025' });
    expect(await store.messages(a.open)).toEqual([]);
    expect(await store.events(a.open)).toEqual([]);
    expect(snapshot()).toBe(before);
  });

  it('covers every operation of the services of the tickets and of the data port', () => {
    const publicMethods = (prototype: object) =>
      Object.getOwnPropertyNames(prototype).filter(
        (name) =>
          name !== 'constructor' &&
          typeof Object.getOwnPropertyDescriptor(prototype, name)?.value ===
            'function',
      );
    // TypeScript's `private` is still a method at run time: the ones the
    // services keep for themselves are named here, with what every change of a
    // ticket goes through, so a new public operation without a case above
    // fails this test.
    const internal = new Set([
      'change',
      'requesterView',
      'noticeOf',
      'requesterTicketOrFail',
      'ticketOrFail',
      'isHeldByOtherTeam',
      'agentNames',
      'addRequesterMessage',
      'measuresFor',
    ]);
    const ofTickets = [
      HelpdeskTicketsService,
      HelpdeskRequestsService,
      HelpdeskTicketUpkeep,
      HelpdeskTicketChanges,
    ].flatMap((service) => publicMethods(service.prototype));
    // One name in two of them would hide behind the case of the other.
    expect(ofTickets).toEqual([...new Set(ofTickets)]);
    const all = [
      ...ofTickets,
      ...publicMethods(HelpdeskDataPort.prototype),
    ].filter((name) => !internal.has(name));

    expect([...new Set(all)].sort()).toEqual(Object.keys(operations).sort());
  });

  it('is not passing by returning nothing: the first organization sees its own', async () => {
    as('org-a');

    expect((await tickets.listTickets(1, 100)).data).toHaveLength(6);
    const own = await tickets.getTicket(a.open);
    expect(own.messages.map((m) => m.visibility)).toEqual([
      'PUBLIC',
      'INTERNAL',
    ]);
    expect(own.events.map((e) => e.kind)).toEqual(['PRIORITY']);
    expect((await requests.listMyTickets('shared', 1, 100)).data).toHaveLength(
      1,
    );
    expect(await port.exportForRequester('shared')).toHaveLength(1);
    expect((await port.openTickets(100)).total).toBe(2);
    expect(await upkeep.returnDecidedHandovers()).toBe(1);
    expect(await upkeep.closeSolvedTickets()).toBe(1);
    expect(await upkeep.solveUnansweredTickets()).toBe(1);
    expect(await upkeep.remindWaitingTickets()).toBe(1);
  });

  it('would catch a query that forgets the organization', async () => {
    // The same list, asked of the database without the organization, is what
    // a forgotten filter would return: it holds tickets of both.
    const unscoped = await db.supportTicket.findMany({ where: {} });

    expect(idsOf(unscoped).some(ofOrgA)).toBe(true);
    expect(unscoped.some((t) => t.organizationId === 'org-b')).toBe(true);
  });
});
