import type { HelpdeskStore } from '../helpdesk.store.js';
import type { HelpdeskGuestLimit } from '../helpdesk-guest-limit.js';
import type {
  AccountCardProvider,
  AgentDirectory,
  HandoverGateway,
  RequesterDirectory,
  RequesterNotifier,
  ServiceLevelProvider,
  StaffActionLog,
  TeamChannel,
} from '../helpdesk-host.contracts.js';
import type { HelpdeskReplyAddress } from '../helpdesk-reply-address.js';
import { HelpdeskRequestsService } from '../helpdesk-requests.service.js';
import { HelpdeskTicketChanges } from '../helpdesk-ticket-changes.js';
import { HelpdeskTicketUpkeep } from '../helpdesk-ticket-upkeep.js';
import { HelpdeskTicketsService } from '../helpdesk-tickets.service.js';

/** The services of the tickets, joined as the module joins them. */
export function ticketServices(
  store: HelpdeskStore,
  requesters: RequesterDirectory,
  accountCards: AccountCardProvider,
  handover: HandoverGateway,
  notifier: RequesterNotifier,
  teamChannel: TeamChannel,
  staffLog: StaffActionLog,
  agents: AgentDirectory,
  replyAddress: HelpdeskReplyAddress,
  serviceLevels: ServiceLevelProvider,
  guestLimit: HelpdeskGuestLimit,
) {
  const changes = new HelpdeskTicketChanges(store, replyAddress);
  return {
    tickets: new HelpdeskTicketsService(
      changes,
      store,
      requesters,
      accountCards,
      handover,
      notifier,
      staffLog,
      agents,
    ),
    requests: new HelpdeskRequestsService(
      changes,
      store,
      notifier,
      teamChannel,
      serviceLevels,
      guestLimit,
    ),
    upkeep: new HelpdeskTicketUpkeep(changes, store, handover, notifier),
  };
}
