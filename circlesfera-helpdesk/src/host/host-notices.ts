import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type EmailInTrouble,
  ORGANIZATION_SCOPE,
  type OrganizationScope,
  type RequesterNotifier,
  type StaffActionLog,
  type TeamChannel,
  type TicketNotice,
} from './helpdesk-host.contracts.js';
import type { HostFailure } from './host-client.js';

/** The path of each notice under the host's base URL. */
export const NOTICE_CONTRACT = {
  answer: 'requester-notifier/answer',
  remind: 'requester-notifier/remind',
  unmatchedSender: 'requester-notifier/unmatched-sender',
  ticketOpened: 'team-channel/ticket-opened',
  requesterReplied: 'team-channel/requester-replied',
  emailInTrouble: 'team-channel/email-in-trouble',
  recordStaffAction: 'staff-action-log/record',
} as const;

export type NoticeContract =
  (typeof NOTICE_CONTRACT)[keyof typeof NOTICE_CONTRACT];

/** How long a notice is kept once the host has taken it. */
export const DELIVERED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** How long a notice that was never taken is kept, for a look at it. */
export const UNSENT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** A notice taken from the outbox for one attempt. */
export interface ClaimedNotice {
  id: string;
  organizationId: string;
  /** The organization's slug, as the logs name it. */
  organization: string;
  contract: string;
  payload: Prisma.JsonObject;
  /** Attempts begun, this one included. */
  attempts: number;
  createdAt: Date;
}

/** The writer of the outbox: the app's client or the caller's transaction. */
export type NoticeDb = Pick<Prisma.TransactionClient, 'helpdeskHostNotice'>;

/** The outbox table, in the schema the address names. */
export function noticesTable(schema: string | undefined): Prisma.Sql {
  const table = '"helpdesk_host_notices"';
  return Prisma.raw(
    schema === undefined ? table : `"${schema.replaceAll('"', '""')}".${table}`,
  );
}

/**
 * The outbox of the notices to the hosts: a notice is written here and
 * returns at once; the worker (host-notice-worker.ts) sends it.
 */
@Injectable()
export class HostNoticeOutbox {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /**
   * Keeps a notice for an organization's host. Given the caller's
   * transaction, the notice is kept only if the caller's change is.
   */
  async add(
    organizationId: string,
    contract: NoticeContract,
    payload: Prisma.InputJsonObject,
    db: NoticeDb = this.prisma,
  ): Promise<string> {
    const { id } = await db.helpdeskHostNotice.create({
      data: { organizationId, contract, payload },
      select: { id: true },
    });
    return id;
  }

  /**
   * Takes up to `limit` notices that are due, counts an attempt on each and
   * holds them until `leaseUntil`: by then the attempt is over, or taken to
   * have died and begun again. One statement, and rows another instance is
   * taking at the same moment are skipped, never waited for: two instances
   * never take the same notice.
   */
  async claim(
    now: Date,
    limit: number,
    leaseUntil: Date,
  ): Promise<ClaimedNotice[]> {
    const table = noticesTable(this.prisma.schema);
    const claimed = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      UPDATE ${table}
      SET "attempts" = "attempts" + 1, "nextAttemptAt" = ${leaseUntil}
      WHERE "id" IN (
        SELECT "id" FROM ${table}
        WHERE "status" = 'PENDING' AND "nextAttemptAt" <= ${now}
        ORDER BY "nextAttemptAt"
        LIMIT CAST(${limit} AS INTEGER)
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "id"`);
    if (claimed.length === 0) return [];
    const notices = await this.prisma.helpdeskHostNotice.findMany({
      where: { id: { in: claimed.map(({ id }) => id) } },
      include: { organization: { select: { slug: true } } },
    });
    return notices.map((notice) => ({
      id: notice.id,
      organizationId: notice.organizationId,
      organization: notice.organization.slug,
      contract: notice.contract,
      payload: notice.payload as Prisma.JsonObject,
      attempts: notice.attempts,
      createdAt: notice.createdAt,
    }));
  }

  async delivered(id: string, at: Date): Promise<void> {
    await this.prisma.helpdeskHostNotice.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'DELIVERED', deliveredAt: at, lastFailure: null },
    });
  }

  async retryAt(id: string, failure: HostFailure, at: Date): Promise<void> {
    await this.prisma.helpdeskHostNotice.updateMany({
      where: { id, status: 'PENDING' },
      data: { nextAttemptAt: at, lastFailure: failure },
    });
  }

  /** No longer sent: `FAILED` after too many attempts, `SKIPPED` without a host. */
  async stop(
    id: string,
    status: 'FAILED' | 'SKIPPED',
    failure: HostFailure,
  ): Promise<void> {
    await this.prisma.helpdeskHostNotice.updateMany({
      where: { id, status: 'PENDING' },
      data: { status, lastFailure: failure },
    });
  }

  /** Deletes the notices past their retention; pending ones are kept. */
  async purge(now: number): Promise<number> {
    const { count } = await this.prisma.helpdeskHostNotice.deleteMany({
      where: {
        OR: [
          {
            status: 'DELIVERED',
            createdAt: { lt: new Date(now - DELIVERED_RETENTION_MS) },
          },
          {
            status: { in: ['FAILED', 'SKIPPED'] },
            createdAt: { lt: new Date(now - UNSENT_RETENTION_MS) },
          },
        ],
      },
    });
    return count;
  }
}

/** Keeps notices for the host of the organization in scope. */
@Injectable()
export class HostNotices {
  constructor(
    @Inject(ORGANIZATION_SCOPE) private readonly scope: OrganizationScope,
    @Inject(HostNoticeOutbox) private readonly outbox: HostNoticeOutbox,
  ) {}

  async keep(
    contract: NoticeContract,
    payload: Prisma.InputJsonObject,
  ): Promise<void> {
    await this.outbox.add(this.scope.current(), contract, payload);
  }
}

/** What a notice says of a ticket: the fields of TicketNotice, no more. */
function ticketOf(ticket: TicketNotice): Prisma.InputJsonObject {
  return {
    id: ticket.id,
    reference: ticket.reference,
    subject: ticket.subject,
    email: ticket.email,
    requesterRef: ticket.requesterRef,
    replyTo: ticket.replyTo ?? '',
  };
}

@Injectable()
export class HttpRequesterNotifier implements RequesterNotifier {
  constructor(@Inject(HostNotices) private readonly notices: HostNotices) {}

  async answer(ticket: TicketNotice, body: string) {
    await this.notices.keep(NOTICE_CONTRACT.answer, {
      ticket: ticketOf(ticket),
      body,
    });
  }

  async remind(ticket: TicketNotice, solvedInDays: number) {
    await this.notices.keep(NOTICE_CONTRACT.remind, {
      ticket: ticketOf(ticket),
      solvedInDays,
    });
  }

  async unmatchedSender(address: string) {
    await this.notices.keep(NOTICE_CONTRACT.unmatchedSender, { address });
  }
}

@Injectable()
export class HttpTeamChannel implements TeamChannel {
  private readonly logger = new Logger(HttpTeamChannel.name);

  constructor(@Inject(HostNotices) private readonly notices: HostNotices) {}

  /**
   * Returns at once, as the contract has it: the notice is kept in the
   * background, and a notice that cannot be kept is logged, never thrown
   * at the caller. Only the ticket's id and number are sent; the team reads
   * the rest in the Help Desk.
   */
  ticketOpened(ticket: object): void {
    const { id, reference } = ticket as { id?: unknown; reference?: unknown };
    this.notices
      .keep(NOTICE_CONTRACT.ticketOpened, {
        ticket: {
          id: typeof id === 'string' ? id : null,
          reference: typeof reference === 'number' ? reference : null,
        },
      })
      .catch((error: unknown) => {
        // The error's name only: a database error can quote the values.
        const kind = error instanceof Error ? error.name : 'unknown';
        this.logger.warn(
          `Host notice ${NOTICE_CONTRACT.ticketOpened} could not be kept: ${kind}`,
        );
      });
  }

  async requesterReplied(ticket: TicketNotice) {
    await this.notices.keep(NOTICE_CONTRACT.requesterReplied, {
      ticket: ticketOf(ticket),
    });
  }

  async emailInTrouble(trouble: EmailInTrouble) {
    await this.notices.keep(NOTICE_CONTRACT.emailInTrouble, {
      trouble: {
        noTicket: trouble.noTicket,
        senderMismatch: trouble.senderMismatch,
        stuck: trouble.stuck,
      },
    });
  }
}

@Injectable()
export class HttpStaffActionLog implements StaffActionLog {
  constructor(@Inject(HostNotices) private readonly notices: HostNotices) {}

  async record(
    agentRef: string,
    targetId: string,
    details: string,
    target: 'ticket' | 'article' = 'ticket',
  ) {
    await this.notices.keep(NOTICE_CONTRACT.recordStaffAction, {
      agentRef,
      targetId,
      details,
      target,
    });
  }
}
