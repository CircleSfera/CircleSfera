import { Inject, Injectable } from '@nestjs/common';
import type {
  HelpdeskPriority,
  TicketCategory,
  TicketStatus,
} from '@prisma/client';
import { HelpdeskStore, type TicketEventInput } from './helpdesk.store.js';
import { HelpdeskReplyAddress } from './helpdesk-reply-address.js';

// What every change of a ticket goes through, whoever makes it, and how a ticket
// is told to its requester.
@Injectable()
export class HelpdeskTicketChanges {
  constructor(
    @Inject(HelpdeskStore) private readonly store: HelpdeskStore,
    @Inject(HelpdeskReplyAddress)
    private readonly replyAddress: HelpdeskReplyAddress,
  ) {}

  noticeOf(ticket: {
    id: string;
    reference: number;
    subject: string;
    email: string;
    userId: string | null;
    locale?: string | null;
  }) {
    return {
      id: ticket.id,
      reference: ticket.reference,
      subject: ticket.subject,
      email: ticket.email,
      requesterRef: ticket.userId,
      // Only a request sent without an account has one.
      ...(ticket.locale ? { locale: ticket.locale } : {}),
      replyTo: this.replyAddress.for(ticket),
    };
  }

  // Changes a ticket and records, with the change, each thing that became
  // different and who made it so.
  change(
    before: {
      id: string;
      status?: TicketStatus;
      category?: TicketCategory;
      priority?: HelpdeskPriority;
      assignedAgentRef?: string | null;
      escalatedReportId?: string | null;
      firstRespondedAt?: Date | null;
      resolutionDueAt?: Date | null;
      pausedAt?: Date | null;
    },
    changes: {
      status?: TicketStatus;
      category?: TicketCategory;
      priority?: HelpdeskPriority;
      assignedAgentRef?: string | null;
      escalatedReportId?: string;
      resolvedAt?: Date | null;
      waitingRemindedAt?: Date | null;
      firstRespondedAt?: Date;
      resolutionDueAt?: Date;
      pausedAt?: Date | null;
    },
    actor: { kind: TicketEventInput['actorKind']; ref: string | null },
    message?: Parameters<HelpdeskStore['updateTicket']>[2],
    // Makes the change only if the ticket is still in this state.
    onlyIfStatus?: TicketStatus,
  ) {
    const events: TicketEventInput[] = [];
    const record = (
      kind: TicketEventInput['kind'],
      from: string | null | undefined,
      to: string | null | undefined,
    ) => {
      if (to === undefined || (from ?? null) === (to ?? null)) return;
      events.push({
        kind,
        fromValue: from ?? null,
        toValue: to ?? null,
        actorKind: actor.kind,
        actorRef: actor.ref,
      });
    };
    record('STATE', before.status, changes.status);
    record('TOPIC', before.category, changes.category);
    record('PRIORITY', before.priority, changes.priority);
    record('ASSIGNMENT', before.assignedAgentRef, changes.assignedAgentRef);
    record('HANDOVER', before.escalatedReportId, changes.escalatedReportId);

    // The times the ticket is measured by move with the change itself, so
    // they can never disagree with its state.
    const now = new Date();
    // The first public answer of an agent, once.
    if (
      before.firstRespondedAt === null &&
      message?.authorKind === 'AGENT' &&
      message.visibility === 'PUBLIC'
    ) {
      changes.firstRespondedAt = now;
    }
    // The resolution clock runs only while the ticket is open: waiting for
    // the requester, with another team, solved or closed, it is stopped.
    // When it runs again its due time moves on by the time it was stopped.
    if (changes.status && before.status && changes.status !== before.status) {
      if (before.status === 'OPEN') {
        changes.pausedAt = now;
      } else if (changes.status === 'OPEN' && before.pausedAt) {
        if (before.resolutionDueAt) {
          changes.resolutionDueAt = new Date(
            before.resolutionDueAt.getTime() +
              (now.getTime() - before.pausedAt.getTime()),
          );
        }
        changes.pausedAt = null;
      }
    }
    return onlyIfStatus
      ? this.store.updateTicket(
          before.id,
          changes,
          message,
          events,
          onlyIfStatus,
        )
      : this.store.updateTicket(before.id, changes, message, events);
  }
}
