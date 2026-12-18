/**
 * What the Help Desk needs from the product of each organization it serves
 * (its host). The Help Desk knows a host only through these contracts. A
 * contract returns plain data, never a record of the host.
 *
 * Started as a copy of circlesfera-backend/src/helpdesk/helpdesk-host.contracts.ts,
 * which the backend keeps until the Help Desk runs on its own; this one has
 * since grown a transaction parameter on each notice method. Over the
 * network each contract is a signed call to an endpoint the organization
 * configures, with a timeout and a plain fallback (no account card,
 * standard service level): see http-host-contracts.ts.
 */

import type { Prisma } from '@prisma/client';

/**
 * The Help Desk transaction a notice is written with, as far as the notice
 * needs it: the notice is then kept only if that transaction commits.
 */
export type NoticeTransaction = Pick<
  Prisma.TransactionClient,
  'helpdeskHostNotice'
>;

/** Who a requester is, as far as a list of tickets needs to show. */
export interface RequesterSummary {
  id: string;
  email: string;
  profile: {
    username: string;
    avatar: string | null;
    fullName?: string | null;
  } | null;
}

export interface RequesterDirectory {
  /** The requesters behind these references; unknown ones are left out. */
  describe(requesterRefs: string[]): Promise<Map<string, RequesterSummary>>;
}

/** An agent of the team, as far as a ticket needs to show. */
export interface AgentSummary {
  ref: string;
  name: string;
}

export interface AgentDirectory {
  /** The names of these agents; the ones the host no longer knows are left out. */
  describe(agentRefs: string[]): Promise<Map<string, string>>;
  /** The agents a ticket can be given to: active, and allowed to answer. */
  assignable(): Promise<AgentSummary[]>;
}

/** How fast a requester is to be answered: with preference, or not. */
export type ServiceLevel = 'STANDARD' | 'PRIORITY';

export interface ServiceLevelProvider {
  /**
   * The service level of a requester, as the host decides it. A requester
   * the host does not know is standard.
   */
  levelOf(requesterRef: string): Promise<ServiceLevel>;
}

export interface AccountCardProvider {
  /**
   * Read-only facts about a requester for whoever answers them, or null when
   * the host no longer knows the requester.
   */
  accountCard(requesterRef: string): Promise<Record<string, unknown> | null>;
}

/** Where a case handed to another team stands. */
export interface HandoverCase {
  id: string;
  status: string;
  /** The other team has not decided yet. */
  pending: boolean;
}

export interface HandoverGateway {
  /**
   * Opens a case with the other team for this ticket. Returns null when the
   * requester behind the ticket no longer exists for the host.
   */
  open(ticket: {
    id: string;
    requesterRef: string | null;
    subject: string;
    message: string;
  }): Promise<{ caseRef: string } | null>;
  /** Takes back a case that was opened and could not be linked. */
  withdraw(caseRef: string): Promise<void>;
  cases(caseRefs: string[]): Promise<Map<string, HandoverCase>>;
}

/** What a notice about a ticket needs to know of it. */
export interface TicketNotice {
  id: string;
  reference: number;
  subject: string;
  email: string;
  requesterRef: string | null;
  /**
   * The language of a request sent without an account, when it gave one, as
   * a language tag (such as `en` or `es-419`). The host writes to such a
   * requester in it, since there is no account to take it from.
   */
  locale?: string | null;
  /**
   * The address the requester answers to from their mail app. Empty while
   * email in is off: the email then cannot be answered.
   */
  replyTo?: string;
}

/**
 * Every notice method of RequesterNotifier, TeamChannel and StaffActionLog
 * takes, last, the transaction to write the notice with. A caller passes the
 * transaction that saves the change the notice is about, so a change that
 * rolls back sends no notice; without one, the notice is written at once on
 * its own.
 */
export interface RequesterNotifier {
  /**
   * Tells the requester the team answered: by email, and inside the host
   * product when the requester still exists there.
   */
  answer(
    ticket: TicketNotice,
    body: string,
    tx?: NoticeTransaction,
  ): Promise<void>;
  /**
   * Reminds the requester that the team is waiting for their answer, and
   * that the ticket will be solved in this many days without one.
   */
  remind(
    ticket: TicketNotice,
    solvedInDays: number,
    tx?: NoticeTransaction,
  ): Promise<void>;
  /**
   * Tells someone whose email matched no request that the address only
   * receives answers to requests, and where a request is opened.
   */
  unmatchedSender(address: string, tx?: NoticeTransaction): Promise<void>;
}

/** Its notice methods take the caller's transaction, as RequesterNotifier's do. */
export interface TeamChannel {
  /**
   * Tells the team a ticket was opened. Without a transaction it never
   * rejects (a notice that cannot be written is logged) and the caller need
   * not wait for it. A caller that passes its transaction waits for it
   * before the transaction ends, and a failed write rejects, since it has
   * aborted that transaction.
   */
  ticketOpened(ticket: object, tx?: NoticeTransaction): Promise<void>;
  /** Tells the team the requester answered in a ticket. */
  requesterReplied(ticket: TicketNotice, tx?: NoticeTransaction): Promise<void>;
  /** Tells the team that email in needs a look. Counts only. */
  emailInTrouble(
    trouble: EmailInTrouble,
    tx?: NoticeTransaction,
  ): Promise<void>;
}

/** What went wrong with the email that arrived, in numbers. */
export interface EmailInTrouble {
  /** In the last hour: sent to no ticket. */
  noTicket: number;
  /** In the last hour: sent to a ticket by someone who is not its requester. */
  senderMismatch: number;
  /** Kept and still not looked at after a quarter of an hour. */
  stuck: number;
}

/** Its notice method takes the caller's transaction, as RequesterNotifier's do. */
export interface StaffActionLog {
  /**
   * Records what someone of the staff did in the host's staff audit log:
   * to a ticket, unless another thing is named.
   */
  record(
    agentRef: string,
    targetId: string,
    details: string,
    target?: 'ticket' | 'article',
    tx?: NoticeTransaction,
  ): Promise<void>;
}

export interface OrganizationScope {
  /**
   * The Help Desk organization the current request belongs to. It is
   * decided from who is signed in; it never comes from the request.
   */
  current(): string;
}

export const ORGANIZATION_SCOPE = Symbol('helpdesk.organizationScope');
export const REQUESTER_DIRECTORY = Symbol('helpdesk.requesterDirectory');
export const AGENT_DIRECTORY = Symbol('helpdesk.agentDirectory');
export const SERVICE_LEVEL_PROVIDER = Symbol('helpdesk.serviceLevelProvider');
export const ACCOUNT_CARD_PROVIDER = Symbol('helpdesk.accountCardProvider');
export const HANDOVER_GATEWAY = Symbol('helpdesk.handoverGateway');
export const REQUESTER_NOTIFIER = Symbol('helpdesk.requesterNotifier');
export const TEAM_CHANNEL = Symbol('helpdesk.teamChannel');
export const STAFF_ACTION_LOG = Symbol('helpdesk.staffActionLog');
