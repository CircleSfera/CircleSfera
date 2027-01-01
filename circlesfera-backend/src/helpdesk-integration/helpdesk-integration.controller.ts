import {
  Body,
  Controller,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { EmailDeliveryService } from '../email/email-delivery.service.js';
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
  type RequesterSummary,
  SERVICE_LEVEL_PROVIDER,
  type ServiceLevelProvider,
  STAFF_ACTION_LOG,
  type StaffActionLog,
  type TicketNotice,
} from '../helpdesk/helpdesk-host.contracts.js';
import { CircleSferaTeamChannel } from '../helpdesk-host/circlesfera-helpdesk-host.js';
import {
  AnswerNoticeDto,
  AssignableAgentsDto,
  DescribeAgentsDto,
  DescribeRequestersDto,
  EmailInTroubleNoticeDto,
  HandoverCasesDto,
  OpenHandoverDto,
  RemindNoticeDto,
  RequesterRefDto,
  RequesterRepliedNoticeDto,
  StaffActionNoticeDto,
  TicketNoticeDto,
  TicketOpenedNoticeDto,
  UnmatchedSenderNoticeDto,
  WithdrawHandoverDto,
} from './dto/host-contracts.dto.js';
import {
  HELPDESK_HOST_ROUTE,
  HOST_NOTICE_CONTRACT as NOTICE,
  HOST_QUERY_CONTRACT as QUERY,
} from './helpdesk-host-paths.js';
import { reportHostFailure } from './host-failure-report.js';
import { HostNoticeOnce } from './host-notice-once.js';
import {
  HelpdeskHostSignatureGuard,
  HostContractRoute,
} from './host-signature.guard.js';

/**
 * Per route and per address, so one contract never starves another. The
 * Help Desk sends at most 20 notices every 5 seconds, side by side (4 a
 * second, 240 a minute, 14,400 an hour, all of one contract at worst), and
 * a query for each page an agent opens.
 */
export const HELPDESK_HOST_THROTTLE = {
  short: { limit: 50, ttl: 1000 },
  medium: { limit: 1200, ttl: 60_000 },
  long: { limit: 30_000, ttl: 3_600_000 },
};

/** The team's alerts that wait for Slack and fail when it did not get them. */
type HostTeamAlerts = Pick<
  CircleSferaTeamChannel,
  | 'ticketOpenedDelivered'
  | 'requesterRepliedDelivered'
  | 'emailInTroubleDelivered'
>;

/** Of the emails, only the scope that fails a send it could not queue. */
type HostEmail = Pick<EmailDeliveryService, 'failingWhenUnqueued'>;

/** A requester as the contract describes one: these fields, no more. */
function requesterOf(requester: RequesterSummary): RequesterSummary {
  const { profile } = requester;
  return {
    id: requester.id,
    email: requester.email,
    profile: profile
      ? {
          username: profile.username,
          avatar: profile.avatar ?? null,
          ...(profile.fullName === undefined
            ? {}
            : { fullName: profile.fullName }),
        }
      : null,
  };
}

function ticketOf(ticket: TicketNoticeDto): TicketNotice {
  return {
    id: ticket.id,
    reference: ticket.reference,
    subject: ticket.subject,
    email: ticket.email,
    requesterRef: ticket.requesterRef,
    // Left out by a Help Desk that does not send it: the default language.
    locale: ticket.locale ?? null,
    replyTo: ticket.replyTo,
  };
}

// CircleSfera as the host of the Help Desk: each route is one contract of
// the Help Desk's README ("Calling the host"), answered by CircleSfera's own
// implementation of it (helpdesk-host/). No session and no cookies: the
// write protection (csrf.config.ts) leaves out exactly these paths, and the
// guard asks for the Help Desk's signature instead. Nothing a call carries
// is logged.
@Controller(HELPDESK_HOST_ROUTE)
@UseGuards(HelpdeskHostSignatureGuard)
@Throttle(HELPDESK_HOST_THROTTLE)
export class HelpdeskIntegrationController {
  private readonly logger = new Logger('HelpdeskHost');

  constructor(
    @Inject(REQUESTER_DIRECTORY)
    private readonly requesters: RequesterDirectory,
    @Inject(AGENT_DIRECTORY) private readonly agents: AgentDirectory,
    @Inject(SERVICE_LEVEL_PROVIDER)
    private readonly serviceLevel: ServiceLevelProvider,
    @Inject(ACCOUNT_CARD_PROVIDER)
    private readonly accountCards: AccountCardProvider,
    @Inject(HANDOVER_GATEWAY) private readonly handover: HandoverGateway,
    @Inject(REQUESTER_NOTIFIER) private readonly notifier: RequesterNotifier,
    @Inject(CircleSferaTeamChannel) private readonly team: HostTeamAlerts,
    @Inject(STAFF_ACTION_LOG) private readonly staffLog: StaffActionLog,
    @Inject(HostNoticeOnce) private readonly notices: HostNoticeOnce,
    @Inject(EmailDeliveryService) private readonly email: HostEmail,
  ) {}

  // A notice is taken (2xx) only once its email is queued: a failure to
  // queue fails the notice, and the Help Desk sends it again.
  private emailed(act: () => Promise<void>): Promise<void> {
    return this.email.failingWhenUnqueued(act);
  }

  /**
   * Runs a contract. A failure is answered 503, logged and sent to the error
   * tracker by the contract and the kind of error only: an error of the
   * database or of a provider can quote what the call carried.
   */
  private async answer<T>(contract: string, run: () => Promise<T>) {
    try {
      return await run();
    } catch (error) {
      if (error instanceof HttpException) throw error;
      const kind = reportHostFailure('call', contract, error);
      this.logger.warn(`Help Desk call to ${contract} failed: ${kind}`);
      throw new ServiceUnavailableException();
    }
  }

  @HostContractRoute(QUERY.describeRequesters)
  describeRequesters(@Body() dto: DescribeRequestersDto) {
    return this.answer(QUERY.describeRequesters, async () => {
      const found = await this.requesters.describe(dto.requesterRefs);
      return {
        requesters: Object.fromEntries(
          [...found].map(([ref, requester]) => [ref, requesterOf(requester)]),
        ),
      };
    });
  }

  @HostContractRoute(QUERY.describeAgents)
  describeAgents(@Body() dto: DescribeAgentsDto) {
    return this.answer(QUERY.describeAgents, async () => ({
      agents: Object.fromEntries(await this.agents.describe(dto.agentRefs)),
    }));
  }

  @HostContractRoute(QUERY.assignableAgents)
  assignableAgents(@Body() _dto: AssignableAgentsDto) {
    return this.answer(QUERY.assignableAgents, async () => ({
      agents: (await this.agents.assignable()).map(({ ref, name }) => ({
        ref,
        name,
      })),
    }));
  }

  @HostContractRoute(QUERY.levelOf)
  levelOf(@Body() dto: RequesterRefDto) {
    return this.answer(QUERY.levelOf, async () => ({
      level: await this.serviceLevel.levelOf(dto.requesterRef),
    }));
  }

  @HostContractRoute(QUERY.accountCard)
  accountCard(@Body() dto: RequesterRefDto) {
    return this.answer(QUERY.accountCard, async () => ({
      card: await this.accountCards.accountCard(dto.requesterRef),
    }));
  }

  @HostContractRoute(QUERY.openHandover)
  openHandover(@Body() dto: OpenHandoverDto) {
    return this.answer(QUERY.openHandover, async () => {
      const opened = await this.handover.open({
        id: dto.ticket.id,
        requesterRef: dto.ticket.requesterRef,
        subject: dto.ticket.subject,
        message: dto.ticket.message,
      });
      return { caseRef: opened?.caseRef ?? null };
    });
  }

  @HostContractRoute(QUERY.withdrawHandover)
  withdrawHandover(@Body() dto: WithdrawHandoverDto) {
    return this.answer(QUERY.withdrawHandover, async () => {
      await this.handover.withdraw(dto.caseRef);
      return {};
    });
  }

  @HostContractRoute(QUERY.handoverCases)
  handoverCases(@Body() dto: HandoverCasesDto) {
    return this.answer(QUERY.handoverCases, async () => {
      const found = await this.handover.cases(dto.caseRefs);
      return {
        cases: Object.fromEntries(
          [...found].map(([ref, { id, status, pending }]) => [
            ref,
            { id, status, pending },
          ]),
        ),
      };
    });
  }

  // The notices: each acted on once by its id; any 2xx tells the Help Desk
  // it was taken, and its body is not read.

  @HostContractRoute(NOTICE.answer, HttpStatus.NO_CONTENT)
  async answerNotice(@Body() dto: AnswerNoticeDto): Promise<void> {
    await this.notices.run(NOTICE.answer, dto.noticeId, () =>
      this.emailed(() => this.notifier.answer(ticketOf(dto.ticket), dto.body)),
    );
  }

  @HostContractRoute(NOTICE.remind, HttpStatus.NO_CONTENT)
  async remindNotice(@Body() dto: RemindNoticeDto): Promise<void> {
    await this.notices.run(NOTICE.remind, dto.noticeId, () =>
      this.emailed(() =>
        this.notifier.remind(ticketOf(dto.ticket), dto.solvedInDays),
      ),
    );
  }

  @HostContractRoute(NOTICE.unmatchedSender, HttpStatus.NO_CONTENT)
  async unmatchedSenderNotice(
    @Body() dto: UnmatchedSenderNoticeDto,
  ): Promise<void> {
    await this.notices.run(NOTICE.unmatchedSender, dto.noticeId, () =>
      this.emailed(() => this.notifier.unmatchedSender(dto.address)),
    );
  }

  // The team's alerts are taken only once Slack has them: an alert that did
  // not reach it fails the notice, and the Help Desk sends it again.

  @HostContractRoute(NOTICE.ticketOpened, HttpStatus.NO_CONTENT)
  async ticketOpenedNotice(@Body() dto: TicketOpenedNoticeDto): Promise<void> {
    await this.notices.run(NOTICE.ticketOpened, dto.noticeId, () =>
      this.team.ticketOpenedDelivered({
        id: dto.ticket.id,
        reference: dto.ticket.reference,
      }),
    );
  }

  @HostContractRoute(NOTICE.requesterReplied, HttpStatus.NO_CONTENT)
  async requesterRepliedNotice(
    @Body() dto: RequesterRepliedNoticeDto,
  ): Promise<void> {
    await this.notices.run(NOTICE.requesterReplied, dto.noticeId, () =>
      this.team.requesterRepliedDelivered(ticketOf(dto.ticket)),
    );
  }

  @HostContractRoute(NOTICE.emailInTrouble, HttpStatus.NO_CONTENT)
  async emailInTroubleNotice(
    @Body() dto: EmailInTroubleNoticeDto,
  ): Promise<void> {
    await this.notices.run(NOTICE.emailInTrouble, dto.noticeId, () =>
      this.team.emailInTroubleDelivered({
        noTicket: dto.trouble.noTicket,
        senderMismatch: dto.trouble.senderMismatch,
        stuck: dto.trouble.stuck,
      }),
    );
  }

  @HostContractRoute(NOTICE.recordStaffAction, HttpStatus.NO_CONTENT)
  async staffActionNotice(@Body() dto: StaffActionNoticeDto): Promise<void> {
    await this.notices.run(NOTICE.recordStaffAction, dto.noticeId, () =>
      this.staffLog.record(dto.agentRef, dto.targetId, dto.details, dto.target),
    );
  }
}
