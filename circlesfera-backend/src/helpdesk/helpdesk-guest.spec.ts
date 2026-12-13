import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeRedis } from '../common/testing/fake-redis.js';
import { HelpdeskStore } from './helpdesk.store.js';
import { HelpdeskGuestLimit } from './helpdesk-guest-limit.js';
import { HelpdeskTicketsService } from './helpdesk-tickets.service.js';
import { InMemoryHelpdeskDb } from './testing/in-memory-helpdesk-db.js';

// A request sent without signing in gives an address nobody confirmed. It
// must never become a ticket of the account that has that address: whoever
// knows someone's email could otherwise put a ticket in their account.
describe('Help Desk: a request without an account', () => {
  let db: InMemoryHelpdeskDb;
  let tickets: HelpdeskTicketsService;
  const notifier = {
    answer: vi.fn(),
    remind: vi.fn(),
    unmatchedSender: vi.fn(),
    guestReceived: vi.fn(),
  };
  const requesters = { describe: vi.fn() };

  beforeEach(() => {
    vi.resetAllMocks();
    db = new InMemoryHelpdeskDb();
    requesters.describe.mockResolvedValue(new Map());
    tickets = new HelpdeskTicketsService(
      new HelpdeskStore(db as never, { current: () => 'org-a' }),
      requesters,
      { accountCard: vi.fn() },
      { open: vi.fn(), withdraw: vi.fn(), cases: vi.fn() },
      notifier,
      {
        ticketOpened: vi.fn(),
        requesterReplied: vi.fn(),
        emailInTrouble: vi.fn(),
      },
      { record: vi.fn() },
      { describe: vi.fn().mockResolvedValue(new Map()), assignable: vi.fn() },
      { for: () => undefined } as never,
      { levelOf: vi.fn().mockResolvedValue('PRIORITY') },
      new HelpdeskGuestLimit(new FakeRedis() as never, {
        current: () => 'org-a',
      }),
    );
  });

  it('is not attached to the account with the same address, in any case', async () => {
    const own = await tickets.createTicket({
      email: 'ana@example.com',
      subject: 'My own request',
      message: 'Written signed in',
      userId: 'u-ana',
    });
    const guest = await tickets.createGuestTicket({
      email: 'ANA@example.com',
      subject: 'Pretending to be Ana',
      message: 'Written by anyone',
    });

    const stored = db.tickets.find((t) => t.reference === guest.reference);
    expect(stored?.userId).toBeNull();
    expect(stored?.email).toBe('ana@example.com');
    // Its first message has no author behind it either.
    expect(
      db.messages.find((m) => m.ticketId === stored?.id)?.authorRef,
    ).toBeNull();

    const mine = await tickets.listMyTickets('u-ana', 1, 100);
    expect(mine.data.map((t) => t.id)).toEqual([own.ticketId]);
    expect(mine.meta.total).toBe(1);
    await expect(
      tickets.getMyTicket('u-ana', stored?.id as string),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      tickets.replyToMyTicket('u-ana', stored?.id as string, { body: 'hi' }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      tickets.rateMyTicket('u-ana', stored?.id as string, { score: 'GOOD' }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('is measured as standard: no account, so no plan gives it preference', async () => {
    const guest = await tickets.createGuestTicket({
      email: 'someone@example.com',
      subject: 'Locked out',
      message: 'I cannot sign in',
      locale: 'en',
    });

    const stored = db.tickets.find((t) => t.reference === guest.reference);
    expect(stored).toMatchObject({
      serviceLevel: 'STANDARD',
      priority: 'NORMAL',
      locale: 'en',
    });
  });

  it('keeps the language and no account when a closed request is continued by email', async () => {
    const guest = await tickets.createGuestTicket({
      email: 'someone@example.com',
      subject: 'Locked out',
      message: 'I cannot sign in',
      locale: 'en',
    });
    const closed = db.tickets.find((t) => t.reference === guest.reference);
    Object.assign(closed as object, { status: 'CLOSED' });

    const continuedId = await tickets.replyByEmail(
      closed?.id as string,
      'It happens again',
    );

    const continued = db.tickets.find((t) => t.id === continuedId);
    expect(continued).toMatchObject({
      previousTicketId: closed?.id,
      userId: null,
      locale: 'en',
    });
  });

  it('shows the agent no requester and that no account is behind it', async () => {
    const guest = await tickets.createGuestTicket({
      email: 'someone@example.com',
      subject: 'Locked out',
      message: 'I cannot sign in',
    });
    const stored = db.tickets.find((t) => t.reference === guest.reference);

    const view = await tickets.getTicket(stored?.id as string);

    expect(view.user).toBeNull();
    expect(view.withoutAccount).toBe(true);
    expect(await tickets.accountCard(stored?.id as string)).toBeNull();
  });
});
