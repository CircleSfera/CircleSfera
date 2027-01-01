import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HelpdeskStore } from './helpdesk.store.js';
import type { HelpdeskRequestsService } from './helpdesk-requests.service.js';
import type { HelpdeskTicketUpkeep } from './helpdesk-ticket-upkeep.js';
import type { HelpdeskTicketsService } from './helpdesk-tickets.service.js';
import { InMemoryHelpdeskDb } from './testing/in-memory-helpdesk-db.js';
import { ticketServices } from './testing/ticket-services.js';

// What a ticket is measured by: its service level, its due times, the first
// response and the pauses of its clock. The real store and service on rows
// in memory, with the clock in the hands of the test.
describe('Help Desk: service level and due times', () => {
  const HOUR = 60 * 60 * 1000;
  const START = Date.parse('2026-03-01T00:00:00Z');
  const at = (hours: number) => new Date(START + hours * HOUR);
  const atHour = (hours: number) => vi.setSystemTime(at(hours));

  let db: InMemoryHelpdeskDb;
  let organization: string;
  let requests: HelpdeskRequestsService;
  let tickets: HelpdeskTicketsService;
  let upkeep: HelpdeskTicketUpkeep;
  const serviceLevels = { levelOf: vi.fn() };
  const handover = { open: vi.fn(), withdraw: vi.fn(), cases: vi.fn() };

  const row = (id: string) =>
    db.tickets.find((t) => t.id === id) as Record<string, unknown>;
  const open = async (requester = 'ana') =>
    (
      await requests.createTicket({
        email: `${requester}@example.com`,
        subject: 'Help',
        message: 'I cannot get paid',
        userId: requester,
      })
    ).ticketId;
  const answer = (id: string, status: 'OPEN' | 'WAITING' | 'RESOLVED') =>
    tickets.addMessage('agent-1', id, {
      body: 'An answer',
      visibility: 'PUBLIC',
      status,
    });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    atHour(0);
    db = new InMemoryHelpdeskDb();
    organization = 'org-a';
    db.serviceTargets.push(
      {
        organizationId: 'org-a',
        serviceLevel: 'STANDARD',
        firstResponseMinutes: 1440,
        resolutionMinutes: 4320,
      },
      {
        organizationId: 'org-a',
        serviceLevel: 'PRIORITY',
        firstResponseMinutes: 240,
        resolutionMinutes: 4320,
      },
      {
        organizationId: 'org-b',
        serviceLevel: 'STANDARD',
        firstResponseMinutes: 60,
        resolutionMinutes: 120,
      },
    );
    serviceLevels.levelOf.mockResolvedValue('STANDARD');
    handover.open.mockResolvedValue({ caseRef: 'case-1' });
    handover.cases.mockResolvedValue(new Map());
    ({ requests, tickets, upkeep } = ticketServices(
      new HelpdeskStore(db as never, { current: () => organization }),
      { describe: vi.fn().mockResolvedValue(new Map()) },
      { accountCard: vi.fn() },
      handover,
      {
        answer: vi.fn(),
        remind: vi.fn(),
        unmatchedSender: vi.fn(),
        guestReceived: vi.fn(),
      },
      {
        ticketOpened: vi.fn(),
        requesterReplied: vi.fn().mockResolvedValue(undefined),
        emailInTrouble: vi.fn(),
        guestCeilingReached: vi.fn(),
      },
      { record: vi.fn() },
      { describe: vi.fn().mockResolvedValue(new Map()), assignable: vi.fn() },
      { for: () => undefined } as never,
      serviceLevels,
      { admit: vi.fn() } as never,
    ));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('when a ticket is opened', () => {
    it('gives a requester without a plan the standard level, normal priority and its two due times', async () => {
      const id = await open();

      expect(serviceLevels.levelOf).toHaveBeenCalledWith('ana');
      expect(row(id)).toMatchObject({
        serviceLevel: 'STANDARD',
        priority: 'NORMAL',
        firstResponseDueAt: at(24),
        resolutionDueAt: at(72),
        firstRespondedAt: null,
        pausedAt: null,
      });
    });

    it('gives a requester on a paid plan preference: high priority and a first response in four hours', async () => {
      serviceLevels.levelOf.mockResolvedValue('PRIORITY');

      const id = await open();

      expect(row(id)).toMatchObject({
        serviceLevel: 'PRIORITY',
        priority: 'HIGH',
        firstResponseDueAt: at(4),
        resolutionDueAt: at(72),
      });
    });

    it('treats the requester as standard when the host cannot say', async () => {
      serviceLevels.levelOf.mockRejectedValue(new Error('down'));

      expect(row(await open())).toMatchObject({
        serviceLevel: 'STANDARD',
        priority: 'NORMAL',
        firstResponseDueAt: at(24),
      });
    });

    it('uses the targets of its own organization, and measures nothing where there are none', async () => {
      organization = 'org-b';
      expect(row(await open())).toMatchObject({
        firstResponseDueAt: at(1),
        resolutionDueAt: at(2),
      });

      // That organization has no targets for the priority level.
      serviceLevels.levelOf.mockResolvedValue('PRIORITY');
      expect(row(await open())).toMatchObject({
        serviceLevel: 'PRIORITY',
        priority: 'HIGH',
        firstResponseDueAt: null,
        resolutionDueAt: null,
      });
    });

    it('measures a ticket that continues a closed one on its own, at the level of that moment', async () => {
      const id = await open();
      Object.assign(row(id), { status: 'CLOSED' });
      serviceLevels.levelOf.mockResolvedValue('PRIORITY');
      atHour(100);

      await requests.replyToMyTicket('ana', id, { body: 'Again' });

      const continued = db.tickets.find((t) => t.previousTicketId === id);
      expect(continued).toMatchObject({
        serviceLevel: 'PRIORITY',
        priority: 'HIGH',
        firstResponseDueAt: at(104),
        resolutionDueAt: at(172),
      });
      // A requester the host no longer knows is standard, without asking.
      Object.assign(continued as object, { status: 'CLOSED', userId: null });
      serviceLevels.levelOf.mockClear();
      await requests.replyByEmail(continued?.id as string, 'Once more');
      expect(serviceLevels.levelOf).not.toHaveBeenCalled();
      expect(db.tickets.at(-1)).toMatchObject({ serviceLevel: 'STANDARD' });
    });
  });

  describe('the first response', () => {
    it('is the first public answer of an agent, recorded once', async () => {
      const id = await open();
      atHour(3);
      await answer(id, 'OPEN');
      atHour(9);
      await answer(id, 'OPEN');

      expect(row(id).firstRespondedAt).toEqual(at(3));
    });

    it('is not an internal note, nor what the requester writes', async () => {
      const id = await open();
      atHour(1);
      await tickets.addMessage('agent-1', id, {
        body: 'A note',
        visibility: 'INTERNAL',
      });
      await requests.replyToMyTicket('ana', id, { body: 'Any news?' });

      expect(row(id).firstRespondedAt).toBeNull();
    });

    it('counts an answer from the team channel, and one sent with a change of the ticket', async () => {
      const viaChannel = await open();
      const viaChange = await open();
      atHour(2);
      await tickets.answerFromTeamChannel(viaChannel, 'Fixed.', 'agent-1');
      await tickets.updateTicket('agent-1', viaChange, { reply: 'Fixed.' });

      expect(row(viaChannel).firstRespondedAt).toEqual(at(2));
      expect(row(viaChange).firstRespondedAt).toEqual(at(2));
    });
  });

  describe('the resolution clock', () => {
    it('stops while the ticket waits for the requester, and moves on by exactly that time', async () => {
      const id = await open();
      atHour(10);
      await answer(id, 'WAITING');
      expect(row(id)).toMatchObject({
        pausedAt: at(10),
        resolutionDueAt: at(72),
      });

      atHour(40);
      await requests.replyToMyTicket('ana', id, { body: 'Here it is' });

      expect(row(id)).toMatchObject({
        status: 'OPEN',
        pausedAt: null,
        resolutionDueAt: at(102),
      });
      // The first response clock never stops.
      expect(row(id).firstResponseDueAt).toEqual(at(24));
    });

    it('adds up two pauses', async () => {
      const id = await open();
      atHour(10);
      await answer(id, 'WAITING');
      atHour(15);
      await requests.replyToMyTicket('ana', id, { body: 'One' });
      atHour(20);
      await answer(id, 'WAITING');
      atHour(30);
      await requests.replyToMyTicket('ana', id, { body: 'Two' });

      expect(row(id).resolutionDueAt).toEqual(at(72 + 5 + 10));
    });

    it('does not restart when a solved ticket opens again: the time solved is a pause', async () => {
      const id = await open();
      atHour(5);
      await answer(id, 'RESOLVED');
      expect(row(id).pausedAt).toEqual(at(5));

      atHour(25);
      await requests.replyToMyTicket('ana', id, { body: 'Not fixed' });

      expect(row(id)).toMatchObject({
        pausedAt: null,
        resolutionDueAt: at(92),
      });
    });

    it('keeps the start of the pause when the ticket goes from waiting to solved', async () => {
      const id = await open();
      atHour(10);
      await answer(id, 'WAITING');
      atHour(24 * 15);
      Object.assign(row(id), { waitingRemindedAt: at(24 * 7) });
      await upkeep.solveUnansweredTickets();

      expect(row(id)).toMatchObject({ status: 'RESOLVED', pausedAt: at(10) });
    });

    it('stops while the ticket is with another team, and runs again when it comes back', async () => {
      const id = await open();
      atHour(8);
      await tickets.handOver('agent-1', id);
      expect(row(id)).toMatchObject({ status: 'ESCALATED', pausedAt: at(8) });

      atHour(20);
      expect(await upkeep.returnDecidedHandovers()).toBe(1);

      expect(row(id)).toMatchObject({
        status: 'OPEN',
        pausedAt: null,
        resolutionDueAt: at(84),
      });
    });

    it('does not stop for an answer that leaves the ticket open, a note, a priority or an assignment', async () => {
      const id = await open();
      atHour(5);
      await answer(id, 'OPEN');
      await tickets.addMessage('agent-1', id, {
        body: 'A note',
        visibility: 'INTERNAL',
      });
      await tickets.updateTicket('agent-1', id, { priority: 'HIGH' });

      expect(row(id)).toMatchObject({
        pausedAt: null,
        resolutionDueAt: at(72),
      });
    });

    it('leaves a ticket that is not measured without due times, whatever happens to it', async () => {
      const id = await open();
      Object.assign(row(id), {
        firstResponseDueAt: null,
        resolutionDueAt: null,
      });
      atHour(5);
      await answer(id, 'WAITING');
      atHour(9);
      await requests.replyToMyTicket('ana', id, { body: 'Here' });

      expect(row(id)).toMatchObject({
        status: 'OPEN',
        pausedAt: null,
        resolutionDueAt: null,
        firstRespondedAt: at(5),
      });
    });
  });

  describe('the list of open tickets', () => {
    it('puts high priority first and, inside each priority, the one waiting longest', async () => {
      const first = await open('ana');
      atHour(1);
      serviceLevels.levelOf.mockResolvedValue('PRIORITY');
      const paid = await open('bea');
      atHour(2);
      serviceLevels.levelOf.mockResolvedValue('STANDARD');
      const last = await open('carl');
      await tickets.updateTicket('agent-1', last, { priority: 'LOW' });
      atHour(3);
      serviceLevels.levelOf.mockResolvedValue('PRIORITY');
      const paidLater = await open('dora');

      const { data } = await tickets.listTickets(1, 20, 'OPEN');

      expect(data.map((t) => t.id)).toEqual([paid, paidLater, first, last]);
    });

    it('filters to the open tickets past their target', async () => {
      // Standard: first response due at 24 h. Priority: at 4 h.
      const late = await open('ana');
      serviceLevels.levelOf.mockResolvedValue('PRIORITY');
      const lateSooner = await open('bea');
      const answered = await open('carl');
      const waiting = await open('dora');
      const unmeasured = await open('eve');
      Object.assign(row(unmeasured), {
        firstResponseDueAt: null,
        resolutionDueAt: null,
      });
      atHour(1);
      await answer(answered, 'OPEN');
      await answer(waiting, 'WAITING');
      const past = async () =>
        (
          await tickets.listTickets(1, 20, undefined, undefined, {
            target: 'past',
          })
        ).data.map((t) => t.id);

      atHour(3);
      expect(await past()).toEqual([]);
      atHour(5);
      expect(await past()).toEqual([lateSooner]);
      atHour(25);
      expect(await past()).toEqual([lateSooner, late]);
      // Answered in time: it is late only once its resolution is.
      atHour(73);
      expect(await past()).toEqual([lateSooner, answered, late]);
      // A ticket that waits for its requester, or is not measured, never is.
      expect(await past()).not.toContain(waiting);
      expect(await past()).not.toContain(unmeasured);

      organization = 'org-b';
      expect(await past()).toEqual([]);
    });
  });
});
