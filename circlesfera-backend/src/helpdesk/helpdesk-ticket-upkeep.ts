import { Inject, Injectable, Logger } from '@nestjs/common';
import { HelpdeskStore } from './helpdesk.store.js';
import {
  HANDOVER_GATEWAY,
  type HandoverGateway,
  REQUESTER_NOTIFIER,
  type RequesterNotifier,
} from './helpdesk-host.contracts.js';
import { HelpdeskTicketChanges } from './helpdesk-ticket-changes.js';

const DAY_MS = 24 * 60 * 60 * 1000;

// What happens to the tickets with time: reminded, solved, closed, and back from
// the team they were handed to.
@Injectable()
export class HelpdeskTicketUpkeep {
  private readonly logger = new Logger(HelpdeskTicketUpkeep.name);

  constructor(
    @Inject(HelpdeskTicketChanges)
    private readonly changes: HelpdeskTicketChanges,
    @Inject(HelpdeskStore) private readonly store: HelpdeskStore,
    @Inject(HANDOVER_GATEWAY) private readonly handover: HandoverGateway,
    @Inject(REQUESTER_NOTIFIER) private readonly notifier: RequesterNotifier,
  ) {}

  // Closes the tickets that were solved some days ago and got no reply. A
  // reply reopens a ticket, so a solved one is one nobody answered. Safe to
  // run again.
  async closeSolvedTickets(afterDays = 7, limit = 500): Promise<number> {
    const before = new Date(Date.now() - afterDays * DAY_MS);
    const solved = await this.store.ticketsSolvedBefore(before, limit);
    for (const ticket of solved) {
      await this.changes.change(
        ticket,
        { status: 'CLOSED' },
        { kind: 'SYSTEM', ref: null },
      );
    }
    return solved.length;
  }

  // Reminds, once per wait, the requesters the team has been waiting for.
  // The reminder is marked on the ticket before it is sent, so two runs at
  // once send one; a reminder that could not be sent is unmarked and left
  // for the next run.
  async remindWaitingTickets(
    afterDays = 7,
    solvedInDays = 7,
    limit = 200,
  ): Promise<number> {
    const now = new Date();
    const waiting = await this.store.ticketsWaitingSinceBefore(
      new Date(now.getTime() - afterDays * DAY_MS),
      limit,
    );
    let reminded = 0;
    for (const ticket of waiting) {
      if (!(await this.store.claimReminder(ticket.id, now))) continue;
      try {
        await this.notifier.remind(this.changes.noticeOf(ticket), solvedInDays);
        reminded += 1;
      } catch (err: unknown) {
        await this.store.releaseReminder(ticket.id, now);
        this.logger.warn(
          `Reminder of ticket ${ticket.id} not sent: ${err instanceof Error ? err.message : 'unknown error'}`,
        );
      }
    }
    return reminded;
  }

  // Solves the tickets whose requester did not answer the reminder either.
  // Safe to run again: a solved ticket no longer waits.
  async solveUnansweredTickets(afterDays = 7, limit = 200): Promise<number> {
    const now = new Date();
    const unanswered = await this.store.ticketsRemindedBefore(
      new Date(now.getTime() - afterDays * DAY_MS),
      limit,
    );
    for (const ticket of unanswered) {
      await this.changes.change(
        ticket,
        { status: 'RESOLVED', resolvedAt: now },
        { kind: 'SYSTEM', ref: null },
      );
    }
    return unanswered.length;
  }

  // Brings back to support the tickets whose case with another team is
  // decided: the ticket is open again and a note for agents says how it
  // ended. A ticket whose case no longer exists comes back too, so that it
  // is never stuck. Safe to run again: a ticket that came back is no longer
  // with the other team.
  async returnDecidedHandovers(limit = 200): Promise<number> {
    const held = await this.store.ticketsWithOtherTeam(limit);
    if (held.length === 0) return 0;

    const cases = await this.handover.cases(
      held
        .map((ticket) => ticket.escalatedReportId)
        .filter((ref): ref is string => !!ref),
    );

    let returned = 0;
    for (const ticket of held) {
      const handed = ticket.escalatedReportId
        ? cases.get(ticket.escalatedReportId)
        : undefined;
      if (handed?.pending) continue;
      await this.changes.change(
        { ...ticket, status: 'ESCALATED' },
        { status: 'OPEN', resolvedAt: null },
        { kind: 'SYSTEM', ref: null },
        {
          authorKind: 'SYSTEM',
          authorRef: null,
          visibility: 'INTERNAL',
          // A key the agent's screen writes in its own language.
          body: `handover.decided:${handed?.status ?? 'GONE'}`,
        },
      );
      returned += 1;
    }
    return returned;
  }
}
