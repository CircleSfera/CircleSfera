import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable } from '@nestjs/common';
import type {
  HelpdeskPriority,
  TicketCategory,
  TicketStatus,
} from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import { resolvedAtOnStatusChange } from '../common/utils/resolved-at.util.js';
import type { AgentMessageDto } from './dto/agent-message.dto.js';
import { HelpdeskStore, TicketStateChangedError } from './helpdesk.store.js';
import {
  ACCOUNT_CARD_PROVIDER,
  type AccountCardProvider,
  AGENT_DIRECTORY,
  type AgentDirectory,
  HANDOVER_GATEWAY,
  type HandoverGateway,
  REQUESTER_DIRECTORY,
  REQUESTER_NOTIFIER,
  type RequesterDirectory,
  type RequesterNotifier,
  STAFF_ACTION_LOG,
  type StaffActionLog,
} from './helpdesk-host.contracts.js';
import {
  messageEmpty,
  notOpen,
  ticketNotFound,
  withModeration,
} from './helpdesk-refusals.js';
import { HelpdeskTicketChanges } from './helpdesk-ticket-changes.js';

// The tickets as an agent works on them: listed, read, answered, given to another
// agent and handed to another team. Their data comes through the store, which
// applies the organization; everything they need from the product around them
// comes through the host contracts.
@Injectable()
export class HelpdeskTicketsService {
  constructor(
    @Inject(HelpdeskTicketChanges)
    private readonly changes: HelpdeskTicketChanges,
    @Inject(HelpdeskStore) private readonly store: HelpdeskStore,
    @Inject(REQUESTER_DIRECTORY)
    private readonly requesters: RequesterDirectory,
    @Inject(ACCOUNT_CARD_PROVIDER)
    private readonly accountCards: AccountCardProvider,
    @Inject(HANDOVER_GATEWAY) private readonly handover: HandoverGateway,
    @Inject(REQUESTER_NOTIFIER) private readonly notifier: RequesterNotifier,
    @Inject(STAFF_ACTION_LOG) private readonly staffLog: StaffActionLog,
    @Inject(AGENT_DIRECTORY) private readonly agents: AgentDirectory,
  ) {}

  // The names of the agents these references point to, by reference.
  private async agentNames(refs: (string | null | undefined)[]) {
    const wanted = [...new Set(refs.filter((ref): ref is string => !!ref))];
    if (wanted.length === 0) return {};
    return Object.fromEntries(await this.agents.describe(wanted));
  }

  /** The agents a ticket can be given to. */
  assignableAgents() {
    return this.agents.assignable();
  }

  async listTickets(
    page = 1,
    limit = 20,
    status?: string,
    category?: string,
    // Whose tickets: the agent's own, the ones nobody has, or all.
    team: {
      priority?: string;
      assignment?: string;
      agentRef?: string;
      // past: only the open tickets past their target.
      target?: string;
    } = {},
  ) {
    const filters: {
      status?: TicketStatus;
      category?: TicketCategory;
      priority?: HelpdeskPriority;
      assignedAgentRef?: string | null;
    } = {};
    if (team.priority && ['LOW', 'NORMAL', 'HIGH'].includes(team.priority)) {
      filters.priority = team.priority as HelpdeskPriority;
    }
    if (team.assignment === 'unassigned') {
      filters.assignedAgentRef = null;
    } else if (team.assignment === 'mine' && team.agentRef) {
      filters.assignedAgentRef = team.agentRef;
    }
    if (
      status &&
      ['OPEN', 'WAITING', 'RESOLVED', 'CLOSED', 'ESCALATED'].includes(status)
    ) {
      filters.status = status as TicketStatus;
    }
    if (
      category &&
      ['ACCOUNT', 'PAYMENTS', 'CONTENT', 'OTHER'].includes(category)
    ) {
      filters.category = category as TicketCategory;
    }

    // Past target is a list of open tickets, whatever state was asked for.
    const pastTarget = team.target === 'past';
    if (pastTarget) filters.status = 'OPEN';
    const { tickets, total } = await this.store.listTickets(
      filters,
      page,
      limit,
      filters.status === 'OPEN',
      ...(pastTarget ? [new Date()] : []),
    );

    const present = (values: (string | null)[]) => [
      ...new Set(values.filter((value): value is string => !!value)),
    ];
    const [requesters, cases, agents] = await Promise.all([
      this.requesters.describe(present(tickets.map((t) => t.userId))),
      // Where the ticket stands with the other team, when it was handed over
      this.handover.cases(present(tickets.map((t) => t.escalatedReportId))),
      this.agentNames(tickets.map((t) => t.assignedAgentRef)),
    ]);

    return {
      data: tickets.map((ticket) => {
        const handed = ticket.escalatedReportId
          ? cases.get(ticket.escalatedReportId)
          : undefined;
        return {
          ...ticket,
          user: (ticket.userId && requesters.get(ticket.userId)) || null,
          withoutAccount: !ticket.userId,
          escalatedReport: handed
            ? { id: handed.id, status: handed.status }
            : null,
        };
      }),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
      // Who the agents of these tickets are, by reference.
      agents,
    };
  }

  private async ticketOrFail(id: string) {
    const ticket = await this.store.findTicket(id);
    if (!ticket) throw ticketNotFound();
    return ticket;
  }

  // Whether the ticket is with another team that has not decided yet.
  private async isHeldByOtherTeam(ticket: {
    status: TicketStatus;
    escalatedReportId: string | null;
  }) {
    if (ticket.status !== 'ESCALATED' || !ticket.escalatedReportId) {
      return false;
    }
    const cases = await this.handover.cases([ticket.escalatedReportId]);
    return !!cases.get(ticket.escalatedReportId)?.pending;
  }

  // One ticket with its whole conversation, internal notes included: this is
  // the agent's view.
  async getTicket(id: string) {
    const ticket = await this.ticketOrFail(id);
    const [messages, events, rating, requesters, cases] = await Promise.all([
      this.store.messages(ticket.id),
      this.store.events(ticket.id),
      this.store.rating(ticket.id),
      this.requesters.describe(ticket.userId ? [ticket.userId] : []),
      this.handover.cases(
        ticket.escalatedReportId ? [ticket.escalatedReportId] : [],
      ),
    ]);
    const handed = ticket.escalatedReportId
      ? cases.get(ticket.escalatedReportId)
      : undefined;
    return {
      ...ticket,
      user: (ticket.userId && requesters.get(ticket.userId)) || null,
      // No account is behind the ticket: sent without signing in (or its
      // account is gone). Its address was never proven to be of anyone, so
      // it says nothing of who wrote it.
      withoutAccount: !ticket.userId,
      escalatedReport: handed ? { id: handed.id, status: handed.status } : null,
      messages,
      // What changed and who changed it: for agents only.
      events,
      // What the requester thought of the answer, when they said.
      rating,
      // Who the agents named in the ticket are, by reference.
      agents: await this.agentNames([
        ticket.assignedAgentRef,
        ...messages.map((m) => (m.authorKind === 'AGENT' ? m.authorRef : null)),
        ...events.flatMap((e) => [
          e.actorKind === 'AGENT' ? e.actorRef : null,
          ...(e.kind === 'ASSIGNMENT' ? [e.fromValue, e.toValue] : []),
        ]),
      ]),
    };
  }

  // An agent adds to the conversation: an answer the requester receives, or
  // an internal note only agents see.
  async addMessage(agentRef: string, id: string, dto: AgentMessageDto) {
    const body = dto.body.trim();
    if (!body) throw messageEmpty();
    const ticket = await this.ticketOrFail(id);

    if (dto.visibility === 'INTERNAL') {
      // A note changes nothing else and tells nobody.
      await this.store.updateTicket(
        id,
        {},
        {
          authorKind: 'AGENT',
          authorRef: agentRef,
          visibility: 'INTERNAL',
          body,
        },
      );
      await this.staffLog.record(agentRef, id, `Added a note to ticket ${id}`);
      return this.getTicket(id);
    }

    if (ticket.status === 'CLOSED') {
      throw AppException.Conflict(
        ErrorCode.TICKET_CLOSED,
        'A closed ticket cannot be answered',
      );
    }
    if (await this.isHeldByOtherTeam(ticket)) throw withModeration();

    const status = dto.status ?? 'RESOLVED';
    const resolvedAt = resolvedAtOnStatusChange(
      status,
      ticket.resolvedAt,
      ['RESOLVED', 'CLOSED'],
      'OPEN',
    );
    const updated = await this.changes.change(
      ticket,
      {
        status,
        ...(resolvedAt !== undefined && { resolvedAt }),
        // A wait starts with no reminder sent.
        waitingRemindedAt: null,
        // Answering a ticket nobody has makes it theirs.
        ...(!ticket.assignedAgentRef && { assignedAgentRef: agentRef }),
      },
      { kind: 'AGENT', ref: agentRef },
      { authorKind: 'AGENT', authorRef: agentRef, visibility: 'PUBLIC', body },
    );

    await this.notifier.answer(this.changes.noticeOf(updated), body);
    await this.staffLog.record(
      agentRef,
      id,
      `Answered ticket ${id} → ${status}`,
    );
    return this.getTicket(id);
  }

  // An answer written in the team's own channel instead of the Help Desk, by
  // the member of staff behind that channel account: the message and the
  // staff log name them. Returns false when the ticket cannot be answered:
  // missing, closed, already solved or with another team.
  async answerFromTeamChannel(
    id: string,
    text: string,
    agentRef: string,
  ): Promise<boolean> {
    const body = text.trim();
    const ticket = body ? await this.store.findTicket(id) : null;
    if (
      !ticket ||
      ticket.status === 'CLOSED' ||
      ticket.status === 'RESOLVED' ||
      (await this.isHeldByOtherTeam(ticket))
    ) {
      return false;
    }

    const resolvedAt = resolvedAtOnStatusChange(
      'RESOLVED',
      ticket.resolvedAt,
      ['RESOLVED', 'CLOSED'],
      'OPEN',
    );
    const updated = await this.changes.change(
      ticket,
      { status: 'RESOLVED', ...(resolvedAt !== undefined && { resolvedAt }) },
      { kind: 'AGENT', ref: agentRef },
      { authorKind: 'AGENT', authorRef: agentRef, visibility: 'PUBLIC', body },
    );
    await this.notifier.answer(this.changes.noticeOf(updated), body);
    await this.staffLog.record(
      agentRef,
      id,
      `Answered ticket ${id} from Slack → RESOLVED`,
    );
    return true;
  }

  async updateTicket(
    agentRef: string,
    id: string,
    data: {
      status?: TicketStatus;
      reply?: string;
      priority?: HelpdeskPriority;
      category?: TicketCategory;
    },
  ) {
    const existing = await this.ticketOrFail(id);

    // A ticket handed to another team is theirs until they decide its case;
    // support cannot answer or close it meanwhile.
    if (await this.isHeldByOtherTeam(existing)) throw withModeration();

    const answer = data.reply?.trim();
    // A ticket still marked as handed over gets here only once its case is
    // decided; an answer solves it like it solves an open one.
    const effectiveStatus =
      data.status ??
      (answer && ['OPEN', 'ESCALATED'].includes(existing.status)
        ? 'RESOLVED'
        : undefined);

    const changes: Parameters<HelpdeskTicketChanges['change']>[1] = {
      ...(data.priority && { priority: data.priority }),
      ...(data.category && { category: data.category }),
    };
    if (effectiveStatus) {
      changes.status = effectiveStatus;
      const resolvedAt = resolvedAtOnStatusChange(
        effectiveStatus,
        existing.resolvedAt,
        ['RESOLVED', 'CLOSED'],
        'OPEN',
      );
      if (resolvedAt !== undefined) {
        changes.resolvedAt = resolvedAt;
      }
    }

    // An answer sent this way is a message of the conversation, like any
    // other; the ticket's own reply field is not written.
    const ticket = await this.changes.change(
      existing,
      changes,
      { kind: 'AGENT', ref: agentRef },
      answer
        ? {
            authorKind: 'AGENT',
            authorRef: agentRef,
            visibility: 'PUBLIC',
            body: answer,
          }
        : undefined,
    );

    if (answer) {
      await this.notifier.answer(this.changes.noticeOf(ticket), answer);
    }

    await this.staffLog.record(
      agentRef,
      id,
      `Updated ticket ${id}${effectiveStatus ? ` → ${effectiveStatus}` : ''}${answer ? ' (replied)' : ''}`,
    );

    return ticket;
  }

  // Who has the ticket. An agent takes a ticket nobody has and lets go of
  // their own; giving a ticket to someone else, or taking it from them, is
  // for who manages the team.
  async assign(
    actor: { ref: string; canManage: boolean },
    id: string,
    agentRef: string | null,
  ) {
    const ticket = await this.ticketOrFail(id);
    const current = ticket.assignedAgentRef;
    const allowed =
      actor.canManage ||
      (agentRef === actor.ref && !current) ||
      (agentRef === null && current === actor.ref);
    if (!allowed && agentRef !== current) {
      // Taking it for themselves, from a screen that showed nobody had it.
      if (agentRef === actor.ref) {
        throw AppException.Forbidden(
          ErrorCode.TICKET_ALREADY_TAKEN,
          'Somebody else already has this ticket',
        );
      }
      throw AppException.Forbidden(
        ErrorCode.TICKET_ASSIGNED_BY_LEAD,
        'Only who manages the team can assign a ticket to someone else',
      );
    }
    // A ticket goes only to someone who can answer it.
    if (
      agentRef !== null &&
      agentRef !== current &&
      !(await this.agents.assignable()).some((agent) => agent.ref === agentRef)
    ) {
      throw AppException.BadRequest(
        ErrorCode.TICKET_AGENT_NOT_AVAILABLE,
        'This agent cannot be given tickets',
      );
    }
    const updated = await this.changes.change(
      ticket,
      { assignedAgentRef: agentRef },
      { kind: 'AGENT', ref: actor.ref },
    );
    if (agentRef !== current) {
      await this.staffLog.record(
        actor.ref,
        id,
        `Assigned ticket ${id} to ${agentRef ?? 'nobody'}`,
      );
    }
    return updated;
  }

  // Hands a ticket to another team: a case is opened there, linked to the
  // ticket, and the ticket is marked as being with them.
  async handOver(agentRef: string, id: string) {
    const ticket = await this.ticketOrFail(id);
    if (ticket.status !== 'OPEN') throw notOpen();

    const opened = await this.handover.open({
      id: ticket.id,
      requesterRef: ticket.userId,
      subject: ticket.subject,
      message: ticket.message,
    });
    if (!opened) {
      // A case is filed by an account. A ticket names none when it was sent
      // without signing in, or once its account was erased.
      throw ticket.userId
        ? AppException.Conflict(
            ErrorCode.TICKET_ACCOUNT_GONE,
            'The account that wrote this ticket no longer exists',
          )
        : AppException.Conflict(
            ErrorCode.TICKET_WITHOUT_ACCOUNT,
            'No account is behind this ticket, so it cannot be handed over to moderation',
          );
    }

    let updated: Awaited<ReturnType<HelpdeskStore['updateTicket']>>;
    try {
      // Only while the ticket is still open: of two agents handing it over
      // at the same moment, one links its case and the other is refused.
      updated = await this.changes.change(
        ticket,
        { status: 'ESCALATED', escalatedReportId: opened.caseRef },
        { kind: 'AGENT', ref: agentRef },
        undefined,
        'OPEN',
      );
    } catch (error) {
      if (error instanceof TicketStateChangedError) {
        // The ticket changed meanwhile: a case no ticket points at is taken
        // back (one another agent linked is never deleted by withdraw).
        await this.handover.withdraw(opened.caseRef);
        throw notOpen();
      }
      // Any other failure leaves the case: the ticket is still open, so
      // another agent handing it over at this moment may be about to link
      // the same case, and handing it over again finds and links it.
      throw error;
    }

    await this.staffLog.record(
      agentRef,
      id,
      `Handed ticket ${id} to moderation (report ${opened.caseRef})`,
    );

    const cases = await this.handover.cases([opened.caseRef]);
    const handed = cases.get(opened.caseRef);
    return {
      ...updated,
      escalatedReport: handed ? { id: handed.id, status: handed.status } : null,
    };
  }

  // What support needs to know about who wrote a ticket. It reads; it
  // changes nothing.
  async accountCard(id: string) {
    const ticket = await this.ticketOrFail(id);
    if (!ticket.userId) return null;
    return this.accountCards.accountCard(ticket.userId);
  }
}
