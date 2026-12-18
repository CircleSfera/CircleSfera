// Where the Help Desk calls CircleSfera as its host: `POST {base}/{contract}`,
// the base being this API's prefix and HELPDESK_HOST_ROUTE. The write
// protection (common/config/csrf.config.ts) leaves out the same paths, which
// common/ lists itself; the controller's spec keeps the two lists equal.

/** The route under /api/v1 the Help Desk is pointed at. */
export const HELPDESK_HOST_ROUTE = 'helpdesk-host';

/** The contracts that ask CircleSfera something, and the handover. */
export const HOST_QUERY_CONTRACT = {
  describeRequesters: 'requester-directory/describe',
  describeAgents: 'agent-directory/describe',
  assignableAgents: 'agent-directory/assignable',
  levelOf: 'service-level/level-of',
  accountCard: 'account-card',
  openHandover: 'handover/open',
  withdrawHandover: 'handover/withdraw',
  handoverCases: 'handover/cases',
} as const;

/** The notices: they tell CircleSfera something and ask nothing back. */
export const HOST_NOTICE_CONTRACT = {
  answer: 'requester-notifier/answer',
  remind: 'requester-notifier/remind',
  unmatchedSender: 'requester-notifier/unmatched-sender',
  ticketOpened: 'team-channel/ticket-opened',
  requesterReplied: 'team-channel/requester-replied',
  emailInTrouble: 'team-channel/email-in-trouble',
  recordStaffAction: 'staff-action-log/record',
} as const;

export type HostContractPath =
  | (typeof HOST_QUERY_CONTRACT)[keyof typeof HOST_QUERY_CONTRACT]
  | (typeof HOST_NOTICE_CONTRACT)[keyof typeof HOST_NOTICE_CONTRACT];

/** Every contract path, as the Help Desk names it in its signature. */
export const HOST_CONTRACT_PATHS: readonly HostContractPath[] = [
  ...Object.values(HOST_QUERY_CONTRACT),
  ...Object.values(HOST_NOTICE_CONTRACT),
];

/** The full path of each route, as a request reaches the server. */
export const HELPDESK_HOST_PATHS: ReadonlySet<string> = new Set(
  HOST_CONTRACT_PATHS.map(
    (contract) => `/api/v1/${HELPDESK_HOST_ROUTE}/${contract}`,
  ),
);
