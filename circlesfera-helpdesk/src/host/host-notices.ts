import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  type EmailInTrouble,
  type NoticeTransaction,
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
/** How long a notice that was never taken is kept, for counting. */
export const UNSENT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** The failure kind kept on a notice given up for its age, before a send. */
export const EXPIRED = 'expired';
/**
 * The failure kind kept on a notice given up, before a send, for its attempts
 * when none of them left a failure kind of its own.
 */
export const OUT_OF_ATTEMPTS = 'out-of-attempts';

/**
 * What a notice no longer sent keeps of what it said: nothing. Its contract,
 * organization, status, attempts, failure kind and times stay, for counting;
 * the answer bodies and addresses it carried are not kept for no use.
 */
const NO_PAYLOAD: Prisma.InputJsonObject = {};

/** A notice taken from the outbox for one attempt. */
export interface ClaimedNotice {
  id: string;
  organizationId: string;
  /** The organization's slug, as the logs name it. */
  organization: string;
  contract: string;
  payload: Prisma.JsonObject;
  /**
   * Attempts begun, this one included, as the claim counted them: the
   * attempt this instance holds, which each write of its outcome names.
   */
  attempts: number;
  createdAt: Date;
}

/**
 * The notices of one contract, organization and failure kind given up before
 * a send.
 */
export interface GivenUpNotices {
  contract: string;
  /** The organization's slug, as the logs name it. */
  organization: string;
  /** The failure kind each was given up with. */
  failure: string;
  count: number;
}

/** A table, quoted, in the schema the address names. */
export function tableIn(schema: string | undefined, name: string): Prisma.Sql {
  const table = `"${name.replaceAll('"', '""')}"`;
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
    db: NoticeTransaction = this.prisma,
  ): Promise<string> {
    const { id } = await db.helpdeskHostNotice.create({
      data: { organizationId, contract, payload },
      select: { id: true },
    });
    return id;
  }

  /**
   * Gives up, unsent, the due notices that can no longer be sent: those made
   * at or before `oldest`, and those whose attempts reached `maxAttempts`
   * (left pending when the outcome of their last attempt could not be
   * written). Each becomes FAILED, its payload cleared, with as failure
   * kind: for one whose attempts reached `maxAttempts`, the kind of the last
   * failure it kept, or OUT_OF_ATTEMPTS when it kept none, whatever its age;
   * for any other, EXPIRED. A notice an attempt holds is left to that
   * attempt; it is given up here once its lease ends. One statement,
   * skipping rows another instance is taking, as `claim` does, and naming
   * each notice's organization by its slug.
   */
  async giveUp(
    now: Date,
    oldest: Date,
    maxAttempts: number,
  ): Promise<GivenUpNotices[]> {
    const notices = tableIn(this.prisma.schema, 'helpdesk_host_notices');
    const organizations = tableIn(this.prisma.schema, 'helpdesk_organizations');
    const givenUp = await this.prisma.$queryRaw<
      { contract: string; organization: string; failure: string }[]
    >(Prisma.sql`
      UPDATE ${notices} AS "notice"
      SET "status" = 'FAILED', "payload" = '{}'::jsonb,
        "lastFailure" = CASE
          WHEN "notice"."attempts" >= CAST(${maxAttempts} AS INTEGER)
            THEN COALESCE("notice"."lastFailure", CAST(${OUT_OF_ATTEMPTS} AS TEXT))
          ELSE CAST(${EXPIRED} AS TEXT)
        END
      FROM ${organizations} AS "organization"
      WHERE "organization"."id" = "notice"."organizationId"
        AND "notice"."id" IN (
          SELECT "id" FROM ${notices}
          WHERE "status" = 'PENDING' AND "nextAttemptAt" <= ${now}
            AND ("createdAt" <= ${oldest}
              OR "attempts" >= CAST(${maxAttempts} AS INTEGER))
          FOR UPDATE SKIP LOCKED
        )
      RETURNING "notice"."contract", "organization"."slug" AS "organization",
        "notice"."lastFailure" AS "failure"`);
    const counts = new Map<string, GivenUpNotices>();
    for (const { contract, organization, failure } of givenUp) {
      const key = `${organization} ${contract} ${failure}`;
      const entry = counts.get(key) ?? {
        contract,
        organization,
        failure,
        count: 0,
      };
      entry.count += 1;
      counts.set(key, entry);
    }
    return [...counts.values()];
  }

  /**
   * Takes up to `limit` notices that are due, were made after `oldest` and
   * have had fewer than `maxAttempts` attempts, earliest due first, counts an
   * attempt on each and holds them until `leaseUntil`: by then the attempt
   * is over, or taken to have died and begun again. One statement, and rows
   * another instance is taking at the same moment are skipped, never waited
   * for: two instances never take the same notice, and none takes a notice
   * past its age or its attempts. The statement itself returns everything
   * the attempt needs, as it took the notice: nothing is read after it, so
   * an attempt that stalls never sends what a newer attempt left, such as a
   * payload it has since cleared.
   */
  async claim(
    now: Date,
    limit: number,
    leaseUntil: Date,
    oldest: Date,
    maxAttempts: number,
  ): Promise<ClaimedNotice[]> {
    const notices = tableIn(this.prisma.schema, 'helpdesk_host_notices');
    const organizations = tableIn(this.prisma.schema, 'helpdesk_organizations');
    return this.prisma.$queryRaw<ClaimedNotice[]>(Prisma.sql`
      UPDATE ${notices} AS "notice"
      SET "attempts" = "notice"."attempts" + 1, "nextAttemptAt" = ${leaseUntil}
      FROM ${organizations} AS "organization"
      WHERE "organization"."id" = "notice"."organizationId"
        AND "notice"."id" IN (
          SELECT "id" FROM ${notices}
          WHERE "status" = 'PENDING' AND "nextAttemptAt" <= ${now}
            AND "createdAt" > ${oldest}
            AND "attempts" < CAST(${maxAttempts} AS INTEGER)
          ORDER BY "nextAttemptAt"
          LIMIT CAST(${limit} AS INTEGER)
          FOR UPDATE SKIP LOCKED
        )
      RETURNING "notice"."id", "notice"."organizationId",
        "organization"."slug" AS "organization", "notice"."contract",
        "notice"."payload", "notice"."attempts", "notice"."createdAt"`);
  }

  /**
   * The host took the notice. Not fenced by the attempt, unlike the other
   * outcomes: a 2xx means the host has this notice id, whichever attempt
   * sent it, and the host does what a notice says once per id. So a late
   * 2xx from an attempt whose notice was taken again is true and is kept;
   * the newer attempt's own outcome, written after, then changes nothing,
   * as the notice is no longer pending. A notice already given up or
   * delivered is left as it is.
   */
  async delivered(id: string, at: Date): Promise<void> {
    await this.prisma.helpdeskHostNotice.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: 'DELIVERED', deliveredAt: at, lastFailure: null },
    });
  }

  /**
   * Sends the notice again at `at`, if `attempt` is still the latest one
   * and the notice still pending. False when it was not: another instance
   * took the notice again after this attempt's lease ended, or it was
   * delivered or given up meanwhile, and this attempt's outcome is stale.
   */
  async retryAt(
    id: string,
    attempt: number,
    failure: HostFailure,
    at: Date,
  ): Promise<boolean> {
    const { count } = await this.prisma.helpdeskHostNotice.updateMany({
      where: { id, status: 'PENDING', attempts: attempt },
      data: { nextAttemptAt: at, lastFailure: failure },
    });
    return count === 1;
  }

  /**
   * No longer sent: `FAILED` after too many attempts or too long, `SKIPPED`
   * without a host; its payload is cleared. Fenced by the attempt, as
   * `retryAt` is, and false when this attempt's outcome is stale.
   */
  async stop(
    id: string,
    attempt: number,
    status: 'FAILED' | 'SKIPPED',
    failure: HostFailure,
  ): Promise<boolean> {
    const { count } = await this.prisma.helpdeskHostNotice.updateMany({
      where: { id, status: 'PENDING', attempts: attempt },
      data: { status, lastFailure: failure, payload: NO_PAYLOAD },
    });
    return count === 1;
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

  /** With the caller's transaction when given one, else on its own. */
  async keep(
    contract: NoticeContract,
    payload: Prisma.InputJsonObject,
    tx?: NoticeTransaction,
  ): Promise<void> {
    await this.outbox.add(this.scope.current(), contract, payload, tx);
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
    locale: ticket.locale ?? null,
    replyTo: ticket.replyTo ?? '',
  };
}

@Injectable()
export class HttpRequesterNotifier implements RequesterNotifier {
  constructor(@Inject(HostNotices) private readonly notices: HostNotices) {}

  async answer(ticket: TicketNotice, body: string, tx?: NoticeTransaction) {
    await this.notices.keep(
      NOTICE_CONTRACT.answer,
      { ticket: ticketOf(ticket), body },
      tx,
    );
  }

  async remind(
    ticket: TicketNotice,
    solvedInDays: number,
    tx?: NoticeTransaction,
  ) {
    await this.notices.keep(
      NOTICE_CONTRACT.remind,
      { ticket: ticketOf(ticket), solvedInDays },
      tx,
    );
  }

  async unmatchedSender(address: string, tx?: NoticeTransaction) {
    await this.notices.keep(NOTICE_CONTRACT.unmatchedSender, { address }, tx);
  }
}

@Injectable()
export class HttpTeamChannel implements TeamChannel {
  private readonly logger = new Logger(HttpTeamChannel.name);

  constructor(@Inject(HostNotices) private readonly notices: HostNotices) {}

  /**
   * Without a transaction it never rejects: a notice that cannot be kept is
   * logged, never thrown at the caller. With one, a failed write rejects:
   * PostgreSQL has aborted the transaction, and a commit after it rolls back
   * without an error, so swallowing it would lose the caller's change in
   * silence. Only the ticket's id and number are sent; the team reads the
   * rest in the Help Desk.
   */
  async ticketOpened(ticket: object, tx?: NoticeTransaction): Promise<void> {
    const { id, reference } = ticket as { id?: unknown; reference?: unknown };
    try {
      await this.notices.keep(
        NOTICE_CONTRACT.ticketOpened,
        {
          ticket: {
            id: typeof id === 'string' ? id : null,
            reference: typeof reference === 'number' ? reference : null,
          },
        },
        tx,
      );
    } catch (error) {
      if (tx) throw error;
      // The error's name only: a database error can quote the values.
      const kind = error instanceof Error ? error.name : 'unknown';
      this.logger.warn(
        `Host notice ${NOTICE_CONTRACT.ticketOpened} could not be kept: ${kind}`,
      );
    }
  }

  async requesterReplied(ticket: TicketNotice, tx?: NoticeTransaction) {
    await this.notices.keep(
      NOTICE_CONTRACT.requesterReplied,
      { ticket: ticketOf(ticket) },
      tx,
    );
  }

  async emailInTrouble(trouble: EmailInTrouble, tx?: NoticeTransaction) {
    await this.notices.keep(
      NOTICE_CONTRACT.emailInTrouble,
      {
        trouble: {
          noTicket: trouble.noTicket,
          senderMismatch: trouble.senderMismatch,
          stuck: trouble.stuck,
        },
      },
      tx,
    );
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
    tx?: NoticeTransaction,
  ) {
    await this.notices.keep(
      NOTICE_CONTRACT.recordStaffAction,
      { agentRef, targetId, details, target },
      tx,
    );
  }
}
