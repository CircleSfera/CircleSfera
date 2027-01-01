import { ErrorCode } from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Locale, TicketCategory, TicketStatus } from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import type { CreateTicketDto } from './dto/create-ticket.dto.js';
import type { RateTicketDto } from './dto/rate-ticket.dto.js';
import type { RequesterMessageDto } from './dto/requester-message.dto.js';
import { HelpdeskStore } from './helpdesk.store.js';
import { HelpdeskGuestLimit } from './helpdesk-guest-limit.js';
import {
  REQUESTER_NOTIFIER,
  type RequesterNotifier,
  SERVICE_LEVEL_PROVIDER,
  type ServiceLevel,
  type ServiceLevelProvider,
  TEAM_CHANNEL,
  type TeamChannel,
} from './helpdesk-host.contracts.js';
import { messageEmpty, ticketNotFound } from './helpdesk-refusals.js';
import { HelpdeskTicketChanges } from './helpdesk-ticket-changes.js';

const MINUTE_MS = 60 * 1000;

/** A request sent without signing in, as the form gives it. */
export interface GuestTicketRequest {
  email: string;
  subject: string;
  message: string;
  category?: TicketCategory;
  locale?: Locale;
}

// The requests as whoever wrote them has them: opened with an account or without,
// read, answered in the app or by email, and rated.
@Injectable()
export class HelpdeskRequestsService {
  private readonly logger = new Logger(HelpdeskRequestsService.name);

  constructor(
    @Inject(HelpdeskTicketChanges)
    private readonly changes: HelpdeskTicketChanges,
    @Inject(HelpdeskStore) private readonly store: HelpdeskStore,
    @Inject(REQUESTER_NOTIFIER) private readonly notifier: RequesterNotifier,
    @Inject(TEAM_CHANNEL) private readonly teamChannel: TeamChannel,
    @Inject(SERVICE_LEVEL_PROVIDER)
    private readonly serviceLevels: ServiceLevelProvider,
    @Inject(HelpdeskGuestLimit) private readonly guestLimit: HelpdeskGuestLimit,
  ) {}

  // What a ticket opened now by this requester is measured by: its service
  // level, the priority it starts with, and when its first response and its
  // resolution are due. An organization without targets for the level does
  // not measure its tickets.
  private async measuresFor(requesterRef: string | null) {
    const serviceLevel: ServiceLevel = requesterRef
      ? await this.serviceLevels.levelOf(requesterRef).catch(() => 'STANDARD')
      : 'STANDARD';
    const target = await this.store.serviceTarget(serviceLevel);
    const now = Date.now();
    return {
      serviceLevel,
      priority:
        serviceLevel === 'PRIORITY' ? ('HIGH' as const) : ('NORMAL' as const),
      ...(target && {
        firstResponseDueAt: new Date(
          now + target.firstResponseMinutes * MINUTE_MS,
        ),
        resolutionDueAt: new Date(now + target.resolutionMinutes * MINUTE_MS),
      }),
    };
  }

  // A request sent without signing in, by someone who cannot sign in. The
  // address is not proof of anything: the ticket is never attached to an
  // account, whatever account has that address, so nobody can put a ticket
  // in someone else's account. It is confirmed by email with its reference
  // only, and its answers go by email.
  async createGuestTicket(request: GuestTicketRequest) {
    const email = request.email.trim().toLowerCase();
    // However many places the form is sent from, one inbox does not fill
    // the queue or itself, and the organization takes no more than its
    // ceiling. Refused (429, or 503 without Redis) before anything is kept.
    await this.guestLimit.admit(email);

    const ticket = await this.store.openTicket({
      requesterRef: null,
      email,
      subject: request.subject,
      message: request.message,
      // Never null: the column has no empty value, its default is OTHER.
      category: request.category ?? undefined,
      locale: request.locale,
      ...(await this.measuresFor(null)),
    });

    this.teamChannel.ticketOpened(ticket);

    // The request is kept by now: a confirmation that could not be sent must
    // not make the person send it again.
    try {
      await this.notifier.guestReceived({
        address: email,
        reference: ticket.reference,
        locale: request.locale ?? null,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Confirmation of ticket ${ticket.id} not sent: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
    }

    return { success: true, reference: ticket.reference };
  }

  async createTicket(dto: CreateTicketDto & { email: string; userId: string }) {
    const ticket = await this.store.openTicket({
      requesterRef: dto.userId,
      email: dto.email,
      subject: dto.subject,
      message: dto.message,
      // Never null: the column has no empty value, its default is OTHER.
      category: dto.category ?? undefined,
      ...(await this.measuresFor(dto.userId)),
    });

    this.teamChannel.ticketOpened(ticket);

    return {
      success: true,
      message: 'Support ticket created successfully',
      ticketId: ticket.id,
    };
  }

  // What a requester may know of their own ticket. Never the organization,
  // the case with another team, or who is assigned.
  private requesterView(ticket: {
    id: string;
    reference: number;
    subject: string;
    category: TicketCategory;
    status: TicketStatus;
    createdAt: Date;
    updatedAt: Date;
    previousTicketId?: string | null;
  }) {
    return {
      id: ticket.id,
      reference: ticket.reference,
      subject: ticket.subject,
      category: ticket.category,
      status: ticket.status,
      createdAt: ticket.createdAt,
      updatedAt: ticket.updatedAt,
      // The closed request this one continues, when there is one.
      previousTicketId: ticket.previousTicketId ?? null,
    };
  }

  private async requesterTicketOrFail(id: string, requesterRef: string) {
    const ticket = await this.store.findRequesterTicket(id, requesterRef);
    // A ticket of someone else does not exist for this requester.
    if (!ticket) throw ticketNotFound();
    return ticket;
  }

  async listMyTickets(requesterRef: string, page = 1, limit = 20) {
    const { tickets, total } = await this.store.listRequesterTickets(
      requesterRef,
      page,
      limit,
    );
    return {
      data: tickets.map((ticket) => this.requesterView(ticket)),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  // The requester's view of their ticket: its public messages only.
  async getMyTicket(requesterRef: string, id: string) {
    const ticket = await this.requesterTicketOrFail(id, requesterRef);
    const [messages, rating] = await Promise.all([
      this.store.messages(ticket.id, 'PUBLIC'),
      this.store.rating(ticket.id),
    ]);
    return {
      ...this.requesterView(ticket),
      // What they thought of the answer, when they said.
      rating,
      messages: messages.map((message) => ({
        id: message.id,
        // Who of the team answered is not told to the requester.
        authorKind: message.authorKind,
        body: message.body,
        createdAt: message.createdAt,
      })),
    };
  }

  // The requester says whether the answer was good or bad. Only on their own
  // ticket and only while it is solved: an open ticket has no answer to
  // rate yet, and a closed one keeps the rating it has. Rating again
  // replaces the rating.
  async rateMyTicket(requesterRef: string, id: string, dto: RateTicketDto) {
    const ticket = await this.requesterTicketOrFail(id, requesterRef);
    if (ticket.status !== 'RESOLVED') {
      throw AppException.Conflict(
        ErrorCode.TICKET_NOT_SOLVED,
        'Only a solved request can be rated',
      );
    }
    await this.store.rate(ticket.id, dto.score, dto.comment?.trim() || null);
    return this.getMyTicket(requesterRef, id);
  }

  // The requester answers in their own ticket. A solved ticket opens again;
  // a closed one cannot be answered.
  async replyToMyTicket(
    requesterRef: string,
    id: string,
    dto: RequesterMessageDto,
  ) {
    const body = dto.body.trim();
    if (!body) throw messageEmpty();
    const ticket = await this.requesterTicketOrFail(id, requesterRef);
    const written = await this.addRequesterMessage(ticket, body, 'PRODUCT');
    return this.getMyTicket(requesterRef, written);
  }

  // The requester answers by email. Who sent it and to which ticket was
  // settled before this is called; the answer then counts exactly as one
  // written in the product. Returns the ticket that holds the message: the
  // same one, or the new one that continues a closed ticket. Nothing when
  // the ticket is gone.
  async replyByEmail(id: string, text: string): Promise<string | null> {
    const body = text.trim();
    const ticket = body ? await this.store.findTicket(id) : null;
    if (!ticket) return null;
    const written = await this.addRequesterMessage(ticket, body, 'EMAIL');
    return written;
  }

  // A note only agents see, written by the system on a ticket.
  async addSystemNote(id: string, body: string): Promise<void> {
    await this.store.updateTicket(
      id,
      {},
      { authorKind: 'SYSTEM', authorRef: null, visibility: 'INTERNAL', body },
    );
  }

  // What the requester wrote becomes a message of their ticket. A solved or
  // waiting ticket opens again; a closed one stays closed and a new ticket
  // continues it. Returns the ticket that holds the message.
  private async addRequesterMessage(
    ticket: {
      id: string;
      reference: number;
      userId: string | null;
      email: string;
      subject: string;
      status: TicketStatus;
      category: TicketCategory;
      locale?: Locale | null;
    },
    body: string,
    channel: 'PRODUCT' | 'EMAIL',
  ): Promise<string> {
    if (ticket.status === 'CLOSED') {
      // A new ticket with no account behind it is a request without an
      // account: under the same limit as the form. Refused, it throws before
      // anything is written; an email is then put back to be tried again.
      if (!ticket.userId) await this.guestLimit.admit(ticket.email);
      const subject = ticket.subject.startsWith('Re: ')
        ? ticket.subject
        : `Re: ${ticket.subject}`.slice(0, 100);
      const continued = await this.store.openTicket({
        requesterRef: ticket.userId,
        email: ticket.email,
        subject,
        message: body,
        category: ticket.category,
        previousTicketId: ticket.id,
        channel,
        // A request with no account keeps the language it was written in.
        locale: ticket.locale ?? undefined,
        // A ticket that continues a closed one is measured on its own.
        ...(await this.measuresFor(ticket.userId)),
      });
      this.teamChannel.ticketOpened(continued);
      return continued.id;
    }

    // Their reply ends a wait and reopens a solved ticket.
    const reopened =
      ticket.status === 'RESOLVED' || ticket.status === 'WAITING';
    await this.changes.change(
      ticket,
      reopened
        ? { status: 'OPEN', resolvedAt: null, waitingRemindedAt: null }
        : {},
      { kind: 'REQUESTER', ref: ticket.userId },
      {
        authorKind: 'REQUESTER',
        authorRef: ticket.userId,
        visibility: 'PUBLIC',
        body,
        channel,
      },
    );
    // The team hears of it; a failure to tell them does not undo the reply.
    await this.teamChannel
      .requesterReplied(this.changes.noticeOf(ticket))
      .catch(() => undefined);
    return ticket.id;
  }
}
