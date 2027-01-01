import type { SupportTicketCreatedEvent } from '@circlesfera/shared';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AdminAction } from '@prisma/client';
import { accessNotExpired } from '../admin-auth/external-reviewer.js';
import { ENTITLED_STATUSES } from '../common/constants/plan-features.constants.js';
import {
  FIRST_PROFILE_ORDER,
  primaryProfileIdForUser,
  withPrimaryProfile,
} from '../common/utils/user-profile-shape.util.js';
import { EmailDeliveryService } from '../email/email-delivery.service.js';
import { SupportEmailsService } from '../email/support-emails.service.js';
import type {
  AccountCardProvider,
  AgentDirectory,
  EmailInTrouble,
  GuestCeiling,
  GuestReceipt,
  HandoverCase,
  HandoverGateway,
  OrganizationScope,
  RequesterDirectory,
  RequesterNotifier,
  RequesterSummary,
  ServiceLevelProvider,
  StaffActionLog,
  TeamChannel,
  TicketNotice,
} from '../helpdesk/helpdesk-host.contracts.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SlackService } from '../slack/slack.service.js';

// CircleSfera as the host of the Help Desk: how each thing the Help Desk
// asks for is answered from CircleSfera's own records. A requester is a
// User; an agent is an AdminIdentity; the other team is moderation.

/** The one Help Desk organization of today, created by its migration. */
export const CIRCLESFERA_HELPDESK_ORGANIZATION_ID =
  '7c1a4f0e-5b1d-4c7e-9a44-c1dc1e5fe7a0';

// Every requester and every agent of CircleSfera belongs to CircleSfera's
// own Help Desk organization.
@Injectable()
export class CircleSferaOrganizationScope implements OrganizationScope {
  current() {
    return CIRCLESFERA_HELPDESK_ORGANIZATION_ID;
  }
}

@Injectable()
export class CircleSferaRequesterDirectory implements RequesterDirectory {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async describe(requesterRefs: string[]) {
    const found = new Map<string, RequesterSummary>();
    if (requesterRefs.length === 0) return found;
    const users = await this.prisma.user.findMany({
      where: { id: { in: requesterRefs } },
      select: {
        id: true,
        email: true,
        profiles: {
          orderBy: FIRST_PROFILE_ORDER,
          select: { username: true, avatar: true, fullName: true },
        },
      },
    });
    for (const user of users) found.set(user.id, withPrimaryProfile(user));
    return found;
  }
}

@Injectable()
export class CircleSferaAccountCard implements AccountCardProvider {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  // Plan and standing of each Profile.
  async accountCard(requesterRef: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: requesterRef },
      select: {
        id: true,
        isActive: true,
        createdAt: true,
        identityVerifiedAt: true,
        profiles: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            username: true,
            accountType: true,
            verificationLevel: true,
            isAccountBanned: true,
            suspendedUntil: true,
          },
        },
        platformSubscriptions: {
          // The plan, not the Edits Studio Pro add-on, while it still gives
          // what it includes.
          where: { status: { in: [...ENTITLED_STATUSES] }, addOn: false },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            currentPeriodEnd: true,
            cancelAtPeriodEnd: true,
            plan: { select: { name: true } },
          },
        },
      },
    });
    if (!user) return null;

    const [subscription] = user.platformSubscriptions;
    const now = new Date();
    return {
      userId: user.id,
      isActive: user.isActive,
      memberSince: user.createdAt,
      identityVerified: !!user.identityVerifiedAt,
      plan: subscription
        ? {
            name: subscription.plan.name,
            renewsAt: subscription.currentPeriodEnd,
            cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
          }
        : null,
      profiles: user.profiles.map((profile) => ({
        id: profile.id,
        username: profile.username,
        accountType: profile.accountType,
        verificationLevel: profile.verificationLevel,
        banned: profile.isAccountBanned,
        suspended: !!profile.suspendedUntil && profile.suspendedUntil > now,
      })),
    };
  }
}

// The class of the locks that open one case per ticket at a time; the second
// key is the hash of the ticket's id, so different tickets do not wait for
// each other. A two-key lock never meets the one-key locks used elsewhere.
export const HANDOVER_LOCK = 7_340_011;

/** The statuses of a case the trust team still has before it. */
const OPEN_CASE_STATUSES = ['PENDING', 'REVIEWING'] as const;

// Handing a ticket over opens a report in the trust queues.
@Injectable()
export class ModerationHandover implements HandoverGateway {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  // One open case per ticket: asked again for a ticket whose case is still
  // open (a call that timed out and was sent again, two agents at once), it
  // answers with that case instead of filing a second one.
  async open(ticket: {
    id: string;
    requesterRef: string | null;
    subject: string;
    message: string;
  }) {
    // A report is filed by a Profile: the first one of whoever wrote in.
    const reporter = ticket.requesterRef
      ? await this.prisma.profile.findFirst({
          where: { userId: ticket.requesterRef },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        })
      : null;
    if (!reporter) return null;

    const handover = {
      reporterId: reporter.id,
      reason: 'OTHER',
      targetType: 'SYSTEM',
      targetId: ticket.id,
      details: `Support ticket: ${ticket.subject}\n\n${ticket.message}`,
    } as const;
    const report = await this.prisma.$transaction(async (tx) => {
      // Held until the transaction ends: of two calls for the same ticket,
      // the second waits, then finds the case the first filed.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${HANDOVER_LOCK}::int4, hashtext(${ticket.id}::text))`;
      // Only a case a handover filed for this ticket: anyone can report the
      // service with a ticket's id and words, and only the handover sets
      // the ticket a report was filed for.
      const open = await tx.report.findFirst({
        where: {
          handoverTicketId: ticket.id,
          status: { in: [...OPEN_CASE_STATUSES] },
        },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      return (
        open ??
        tx.report.create({
          data: { ...handover, handoverTicketId: ticket.id },
          select: { id: true },
        })
      );
    });
    return { caseRef: report.id };
  }

  // Never a case a ticket points at: since a ticket's open case is shared by
  // every call that opens it, the agent who lost the race to link it must
  // not take away the case the winner linked.
  async withdraw(caseRef: string) {
    await this.prisma.report.deleteMany({
      where: {
        id: caseRef,
        targetType: 'SYSTEM',
        status: 'PENDING',
        supportTicket: { is: null },
      },
    });
  }

  async cases(caseRefs: string[]) {
    const found = new Map<string, HandoverCase>();
    if (caseRefs.length === 0) return found;
    const reports = await this.prisma.report.findMany({
      where: { id: { in: caseRefs } },
      select: { id: true, status: true },
    });
    for (const report of reports) {
      found.set(report.id, {
        id: report.id,
        status: report.status,
        pending: ['PENDING', 'REVIEWING'].includes(report.status),
      });
    }
    return found;
  }
}

// The answer of the team reaches the requester by email, with a link to the
// request, and as a notice in the app on their main Profile. A requester
// with no account gets the answer itself by email instead.
@Injectable()
export class CircleSferaRequesterNotifier implements RequesterNotifier {
  private readonly logger = new Logger(CircleSferaRequesterNotifier.name);

  constructor(
    @Inject(SupportEmailsService) private readonly email: SupportEmailsService,
    @Inject(EmailDeliveryService)
    private readonly delivery: EmailDeliveryService,
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(EventEmitter2) private readonly eventEmitter: EventEmitter2,
  ) {}

  async answer(ticket: TicketNotice, body: string) {
    // No account behind the ticket: the request's page needs a session, so
    // the email carries the whole answer and says how to go on, and there
    // is nobody to give a notice in the app.
    if (!ticket.requesterRef) {
      await this.email.sendSupportGuestReplyEmail(
        ticket.email,
        ticket.locale ?? null,
        ticket.reference,
        body,
        ticket.replyTo,
      );
      return;
    }

    await this.email.sendSupportReplyEmail(
      ticket.email,
      ticket.subject,
      body,
      ticket.id,
      ticket.replyTo,
    );

    // The answer is stored and its email sent by now. A notice in the app
    // that cannot be made must not turn the answer into an error: the agent
    // would send it again. It is recorded instead.
    try {
      const recipientId = ticket.requesterRef
        ? await primaryProfileIdForUser(this.prisma, ticket.requesterRef)
        : null;
      if (!recipientId) return;
      // Its listeners go on on their own: an email they send is never the
      // answer's to fail for.
      this.delivery.asUsual(() =>
        this.eventEmitter.emit('notification.create', {
          recipientId,
          type: 'SYSTEM',
          notice: { key: 'support_answered', subject: ticket.subject },
          targetType: 'support_ticket',
          targetId: ticket.id,
        }),
      );
    } catch (error) {
      this.logger.error(
        `No in-app notice for the answer to ticket ${ticket.id}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  async remind(ticket: TicketNotice, solvedInDays: number) {
    if (!ticket.requesterRef) {
      await this.email.sendSupportGuestReminderEmail(
        ticket.email,
        ticket.locale ?? null,
        ticket.reference,
        solvedInDays,
        ticket.replyTo,
      );
      return;
    }
    await this.email.sendSupportReminderEmail(
      ticket.email,
      ticket.subject,
      ticket.reference,
      ticket.id,
      solvedInDays,
      ticket.replyTo,
    );
  }

  async unmatchedSender(address: string) {
    await this.email.sendSupportUnmatchedEmail(address);
  }

  async guestReceived(receipt: GuestReceipt) {
    await this.email.sendSupportGuestReceivedEmail(
      receipt.address,
      receipt.locale,
      receipt.reference,
    );
  }
}

// A requester has preference when any of their Profiles is on an active
// plan that includes priority support. Plus gives the badge without it, so
// the badge alone is no sign of preference.
@Injectable()
export class PlanServiceLevel implements ServiceLevelProvider {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async levelOf(requesterRef: string) {
    // A plan that still gives what it includes (ENTITLED_STATUSES): a trial,
    // and a renewal being tried again, answer first too.
    const paid = await this.prisma.platformSubscription.count({
      where: {
        status: { in: [...ENTITLED_STATUSES] },
        plan: { features: { has: 'priority_support' } },
        OR: [{ userId: requesterRef }, { profile: { userId: requesterRef } }],
      },
    });
    return paid > 0 ? ('PRIORITY' as const) : ('STANDARD' as const);
  }
}

// Agents are staff identities. A ticket can be given to the active ones
// whose roles let them answer support.
@Injectable()
export class StaffAgentDirectory implements AgentDirectory {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async describe(agentRefs: string[]) {
    const staff = await this.prisma.adminIdentity.findMany({
      where: { id: { in: agentRefs } },
      select: { id: true, displayName: true },
    });
    return new Map(staff.map((one) => [one.id, one.displayName]));
  }

  async assignable() {
    const staff = await this.prisma.adminIdentity.findMany({
      where: {
        status: 'ACTIVE',
        ...accessNotExpired(),
        roles: {
          some: {
            role: {
              OR: [
                { name: 'SUPER_ADMIN' },
                {
                  permissions: {
                    some: {
                      permission: { key: { in: ['support', 'admins.manage'] } },
                    },
                  },
                },
              ],
            },
          },
        },
      },
      orderBy: { displayName: 'asc' },
      select: { id: true, displayName: true },
    });
    return staff.map((one) => ({ ref: one.id, name: one.displayName }));
  }
}

// The team hears about a new ticket through the event the internal channel
// already listens to, and about a reply through the same channel.
@Injectable()
export class CircleSferaTeamChannel implements TeamChannel {
  constructor(
    @Inject(EventEmitter2) private readonly eventEmitter: EventEmitter2,
    @Inject(SlackService) private readonly slack: SlackService,
  ) {}

  ticketOpened(ticket: object) {
    this.eventEmitter.emit(
      'support.ticket_created',
      ticket as SupportTicketCreatedEvent['payload'],
    );
  }

  async requesterReplied(ticket: TicketNotice) {
    await this.slack.sendSupportReplyAlert(ticket);
  }

  async emailInTrouble(trouble: EmailInTrouble) {
    await this.slack.sendSupportEmailInAlert(trouble);
  }

  async guestCeilingReached(ceiling: GuestCeiling): Promise<boolean> {
    return this.slack.sendSupportGuestCeilingAlert(ceiling);
  }

  // The same alerts for a caller that sends again what was not delivered:
  // the Help Desk over HTTP, which takes an answer as delivered. Each waits
  // for Slack and fails when the alert did not reach it. Without a support
  // channel there is nothing to deliver it to, and nothing fails.
  async ticketOpenedDelivered(ticket: object): Promise<void> {
    this.delivered(
      await this.slack.sendSupportAlert(
        ticket as SupportTicketCreatedEvent['payload'],
      ),
    );
  }

  async requesterRepliedDelivered(ticket: TicketNotice): Promise<void> {
    this.delivered(await this.slack.sendSupportReplyAlert(ticket));
  }

  async emailInTroubleDelivered(trouble: EmailInTrouble): Promise<void> {
    this.delivered(await this.slack.sendSupportEmailInAlert(trouble));
  }

  private delivered(sent: boolean): void {
    if (!sent && this.slack.supportAlertsConfigured) {
      throw new TeamAlertNotDelivered();
    }
  }
}

/** A team alert that did not reach Slack. Says nothing of the alert. */
export class TeamAlertNotDelivered extends Error {
  constructor() {
    super('The team alert did not reach Slack');
    this.name = 'TeamAlertNotDelivered';
  }
}

@Injectable()
export class AdminAuditStaffActionLog implements StaffActionLog {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async record(
    agentRef: string,
    targetId: string,
    details: string,
    target: 'ticket' | 'article' = 'ticket',
  ) {
    await this.prisma.adminAuditLog.create({
      data: {
        adminId: agentRef,
        action: AdminAction.MANUAL_OVERRIDE,
        targetType:
          target === 'article' ? 'helpdesk_article' : 'support_ticket',
        targetId,
        details,
      },
    });
  }
}
