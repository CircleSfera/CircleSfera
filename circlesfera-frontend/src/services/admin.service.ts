import type {
  AdRetention,
  HandRefundKind,
  HandRefundReason,
  HandRefundWay,
  PromotionRejectionRule,
  SecondStepResetCheck,
  SecondStepResetStaffCheck,
} from '@circlesfera/shared';
import type { PaginatedResponse } from '../types';
import { apiClient } from './api';

export interface AdminStats {
  users: number;
  posts: number;
  stories: number;
  pendingReports: number;
}

export interface EnhancedStats extends AdminStats {
  newUsersThisWeek: number;
  userGrowth: number;
  newPostsThisWeek: number;
  postGrowth: number;
  engagement: number;
  reportedContentPercent: number;
  activeUsersToday: number;
  recentActivity: AuditLogEntry[];
}

/**
 * What staff checked before a second step may be taken off, and how. The date
 * of birth is the day the person gave (YYYY-MM-DD): the server compares it.
 */
export interface StartTwoStepReset {
  dateOfBirth: string;
  checks: SecondStepResetStaffCheck[];
  note: string;
  removesPasskeys?: boolean;
}

export interface AdminTwoStepReset {
  id: string;
  checks: SecondStepResetCheck[];
  note: string;
  removesPasskeys?: boolean;
  state: 'UNCONFIRMED' | 'WAITING' | 'DONE' | 'STOPPED' | 'EXPIRED';
  createdAt: string;
  confirmBy: string;
  endsAt: string | null;
  endedAt: string | null;
  endedBy:
    | 'LINK'
    | 'SETTINGS'
    | 'STAFF'
    | 'PASSWORD'
    | 'SECOND_STEP'
    | 'NOT_ALLOWED'
    | 'NOT_TOLD'
    | 'ACCOUNT_DELETION'
    | null;
  startedBy: string | null;
}

/** A way an account signs in, with the last reset of its second step. */
export interface AdminSignIn {
  id: string;
  email: string;
  isTwoFactorEnabled: boolean;
  usernames: string[];
  /** Whether the account has one to compare what the person says with. */
  hasDateOfBirth: boolean;
  passkeys?: number;
  /** Somebody in the account stopped the removal of its passkeys. */
  isObjected?: boolean;
  reset: AdminTwoStepReset | null;
}

export interface AuditLogEntry {
  id: string;
  action: string;
  targetType: string;
  targetId: string;
  details: string;
  createdAt: string;
  // The staff member who acted; none for an entry of the system.
  adminId?: string | null;
  adminUsername: string;
}

export interface SystemHealthResponse {
  timestamp: string;
  database: {
    status: 'ONLINE' | 'OFFLINE';
    latencyMs: number;
  };
  queues: {
    ai: { wait: number; active: number; failed: number; completed: number };
    analytics: {
      wait: number;
      active: number;
      failed: number;
      completed: number;
    };
  };
  webhooks: {
    failed24h: number;
    processed24h: number;
  };
}

// The Operations page of the Backoffice (GET /admin/operations/*): counts,
// sizes, ratios and dates only.
export interface OperationsDiskUsage {
  totalBytes: number;
  freeBytes: number;
  usedRatio: number;
}

export interface OperationsResources {
  generatedAt: string;
  host: {
    memoryTotalBytes: number | null;
    memoryAvailableBytes: number | null;
    loadAverage: [number, number, number];
    cpus: number;
  };
  container: { memoryBytes: number | null; memoryLimitBytes: number | null };
  process: {
    heapUsedBytes: number;
    rssBytes: number;
    heapAlertBytes: number;
    rssAlertBytes: number;
  };
  disks: {
    alertRatio: number;
    root: OperationsDiskUsage | null;
    uploads: OperationsDiskUsage | null;
  };
  database: { reachable: boolean; sizeBytes: number | null };
  redis: {
    reachable: boolean;
    usedMemoryBytes: number | null;
    peakMemoryBytes: number | null;
    maxMemoryBytes: number | null;
    evictedKeys: number | null;
  };
  queues: {
    name: string;
    // false when the queue did not answer in time: no counts then.
    reachable: boolean;
    waiting: number | null;
    active: number | null;
    delayed: number | null;
    failed: number | null;
  }[];
  notVisible: string[];
}

export interface OperationsWarehouse {
  generatedAt: string;
  configured: boolean;
  tables:
    | {
        name: string;
        rows: number;
        bytes: number;
        newestRowAt: string | null;
        newestRowUnknown: boolean;
      }[]
    | null;
  readError: 'unreachable' | null;
  exportFolder: 'missing' | 'writable' | 'not_writable';
  recentExports: { name: string; rows: Record<string, number> }[];
  job: {
    completed: number;
    failed: number;
    scheduled: number;
    lastFailure: string | null;
  } | null;
}

export interface OperationsCspSummary {
  days: number;
  firstDay: string | null;
  lastDay: string | null;
  total: number;
  rows: {
    count: number;
    disposition: string;
    directive: string;
    blocked: string;
  }[];
}

/** The nightly copies and the weekly check that they can be restored. */
export interface OperationsBackups {
  tasks: {
    task: 'DATABASE_BACKUP' | 'MEDIA_BACKUP' | 'RESTORE_DRILL';
    // late: none has worked for longer than `lateAfterHours`. never: it has
    // not run yet, or the server makes no copies.
    state: 'ok' | 'failed' | 'late' | 'never';
    lastGoodAt: string | null;
    // Told even when a later run worked.
    lastFailedAt: string | null;
    // Of the last good copy; the check leaves none.
    sizeBytes: number | null;
    lateAfterHours: number;
  }[];
}

/** Lives and recordings running against the limits staff set. */
export interface OperationsLives {
  generatedAt: string;
  lives: {
    onAir: number;
    // Marked on air with no room at the live service: they do not count.
    // 0 when the rooms could not be read.
    withoutRoom: number;
    // False when the live service could not be asked: the lives marked on
    // air in the last 6 hours were counted.
    roomsRead: boolean;
  };
  recordings: { running: number; enabled: boolean };
}

export interface OperationsOrphanFiles {
  generatedAt: string;
  status: 'ok' | 'no_local_storage';
  policy: {
    graceHours: number;
    deletionsPerNight: number;
    deletedContentKeptDays: number;
    maxShare: number;
    shareWindowDays: number;
  };
  files: { count: number; bytes: number };
  // Files of another shape or in a subfolder: the sweep never weighs them.
  foreign: number;
  used: number;
  keptDeleted: number;
  unusedRecent: number;
  // Unused for longer than the grace period.
  orphans: { count: number; bytes: number; nights: number };
  // What the next run would delete: none when it holds back.
  nextRun: { count: number; bytes: number };
  // The sweep's safety stop: when set, it deletes nothing.
  heldBack: {
    reason: 'no_references' | 'share_exceeded';
    recentOrphans: number;
    recentFiles: number;
  } | null;
  breakdown: Record<
    'shape' | 'extension' | 'owner' | 'age' | 'size',
    Record<string, number>
  >;
  record: {
    rows: number;
    withOwner: number;
    withoutOwner: number;
    missingOnDisk: number;
  };
  unrecordedOnDisk: number;
}

export interface AdminUser {
  id: string;
  email: string;
  isActive: boolean;
  isRootBanned?: boolean;
  // Set when the account is being deleted.
  deletedAt?: string | null;
  role: string;
  verificationLevel?: 'BASIC' | 'VERIFIED' | 'BUSINESS' | 'ELITE';
  accountType?: 'PERSONAL' | 'CREATOR' | 'BUSINESS';
  createdAt: string;
  postCount: number;
  suspendedUntil?: string | null;
  profile?: {
    username: string;
    fullName: string | null;
    avatar: string | null;
    standardUrl?: string | null;
    thumbnailUrl?: string | null;
  } | null;
  identityVerifiedAt?: string | null;
  stripeIdentitySessionId?: string | null;
  isTestAccount?: boolean;
}

export interface AdminOperatorRoleOption {
  id: string;
  name: string;
  description: string | null;
}

export interface AdminOperator {
  id: string;
  email: string;
  displayName: string;
  status: 'ACTIVE' | 'DISABLED';
  totpEnabled: boolean;
  lastLoginAt: string | null;
  lastActivityAt: string | null;
  linkedUserId: string | null;
  // Whether the identity has set a staff password of its own; one that has
  // not still signs in with its CircleSfera account's, or has not yet used
  // its access link.
  ownPassword?: boolean;
  // When the identity stops working, if it does; an external reviewer
  // always has one.
  accessExpiresAt: string | null;
  externalReviewer: boolean;
  createdAt: string;
  updatedAt: string;
  roles: AdminOperatorRoleOption[];
}

export interface AdminPost {
  id: string;
  caption: string | null;
  type: string;
  createdAt: string;
  media?:
    | {
        url: string;
        standardUrl?: string;
        thumbnailUrl?: string;
        type?: string;
      }[]
    | null;
  moderationStatus: 'VISIBLE' | 'FLAGGED' | 'HIDDEN' | 'REMOVED';
  user?: {
    profile: {
      username: string;
      avatar?: string | null;
    };
  } | null;
  _count?: {
    likes: number;
    comments: number;
  };
}

// Unified moderation queue item (posts, stories, comments).
export interface AdminModerationItem {
  id: string;
  entityType: 'POST' | 'STORY' | 'COMMENT';
  // PostType for posts only (POST | FRAME); do not use for PATCH.
  type?: string;
  caption: string | null;
  content?: string | null;
  url?: string | null;
  mediaType?: string | null;
  createdAt: string;
  media?:
    | {
        url: string;
        standardUrl?: string;
        thumbnailUrl?: string;
        type?: string;
      }[]
    | null;
  moderationStatus: 'VISIBLE' | 'FLAGGED' | 'HIDDEN' | 'REMOVED';
  moderationNote?: string | null;
  user?: {
    profile: {
      username: string;
      avatar?: string | null;
    };
  } | null;
}

export interface AdminReport {
  id: string;
  reason: string;
  details?: string | null;
  status: string;
  targetType: string;
  targetId: string;
  createdAt: string;
  assignedAdminId?: string | null;
  assignedAdmin?: {
    id: string;
    email: string;
    displayName: string;
  } | null;
  resolvedAt?: string | null;
  internalNotes?: string | null;
  // An intellectual-property report: who holds the right, and the work.
  rightsHolder?: string | null;
  workConcerned?: string | null;
  reporter?: {
    profile?: {
      username: string;
      avatar: string | null;
      standardUrl?: string | null;
      thumbnailUrl?: string | null;
    } | null;
  } | null;
  targetContent?: {
    thumbnail?: string | null;
    // The recording of a reported live, when staff may watch it.
    videoUrl?: string | null;
    text?: string | null;
    type?: string;
    author?: string;
  } | null;
}

export interface ActivityChartDay {
  date: string;
  posts: number;
  users: number;
  stories: number;
  reports: number;
}

export interface TopUser {
  id: string;
  username: string;
  avatar: string | null;
  standardUrl?: string | null;
  thumbnailUrl?: string | null;
  fullName: string | null;
  totalLikes: number;
  totalComments: number;
  engagement: number;
}

/** How many of the people counted were still here. */
export interface StayedShare {
  counted: number;
  active: number;
}

type Stayed = Record<'after1' | 'after7' | 'after30', StayedShare | null>;

/** Who stays, by the week people joined; a group too small says nothing. */
export interface WhoStaysResults {
  smallest: number;
  weeks: Array<
    Stayed & {
      week: string;
      people: number | null;
      subscribed: number | null;
    }
  >;
  all: Stayed;
}

// The recurring monthly income of one kept day (a date, in UTC).
export interface RecurringIncomeDay {
  day: string;
  mrrCents: number;
  activeSubscriptions: number;
}

/** A domain no link on a story may point to, nor its subdomains. */
// A page of a staff list; nextCursor is null on the last page.
export interface StaffListPage<T> {
  items: T[];
  nextCursor: string | null;
}

export interface BlockedLinkDomain {
  id: string;
  domain: string;
  reason: string | null;
  createdAt: string;
  createdBy: { id: string; displayName: string } | null;
}

export interface AdminHashtag {
  id: string;
  tag: string;
  postCount: number;
  // Hidden by staff: search does not offer it and its page lists nothing.
  isHidden: boolean;
  createdAt: string;
}

export interface AdminModerationRule {
  id: string;
  keyword: string;
  action: 'BLOCK' | 'FLAG' | 'MUTE';
  isActive: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminComment {
  id: string;
  content: string;
  createdAt: string;
  user?: {
    profile?: {
      username: string;
      avatar: string | null;
      standardUrl?: string | null;
      thumbnailUrl?: string | null;
    } | null;
  } | null;
  post?: { id: string; caption: string | null } | null;
  moderationStatus: 'VISIBLE' | 'FLAGGED' | 'HIDDEN' | 'REMOVED';
}

export interface AdminStory {
  id: string;
  url: string;
  mediaType: string;
  expiresAt: string;
  createdAt: string;
  user?: {
    profile?: {
      username: string;
      avatar: string | null;
      standardUrl?: string | null;
      thumbnailUrl?: string | null;
    } | null;
  } | null;
  _count?: { views: number; reactions: number };
  moderationStatus: 'VISIBLE' | 'FLAGGED' | 'HIDDEN' | 'REMOVED';
}

export interface AdminUserStrike {
  id: string;
  profileId: string;
  username: string;
  kind: 'WARNING' | 'STRIKE';
  reason: string;
  consequence: 'NONE' | 'SUSPENDED' | 'BANNED';
  reportId: string | null;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  status: 'ACTIVE' | 'EXPIRED' | 'REVOKED';
}

// The serious causes for which staff may suspend one Profile directly.
export const SUSPENSION_CAUSES = [
  'CHILD_EXPLOITATION',
  'VIOLENCE',
  'ILLEGAL',
  'HATE_SPEECH',
  'HARASSMENT',
  'SCAM',
  'COMPROMISED',
] as const;
export type SuspensionCause = (typeof SUSPENSION_CAUSES)[number];

// One Profile of a person with its own kind, badge and standing.
export interface AdminProfileStanding {
  id: string;
  username: string;
  fullName: string | null;
  accountType: 'PERSONAL' | 'CREATOR' | 'BUSINESS';
  verificationLevel: 'BASIC' | 'VERIFIED' | 'BUSINESS' | 'ELITE';
  isAccountBanned: boolean;
  suspendedUntil: string | null;
  suspensionCause: SuspensionCause | null;
}

export interface AdminUserDetail {
  id: string;
  email: string;
  isActive: boolean;
  role: string;
  createdAt: string;
  identityVerifiedAt?: string | null;
  botLabeledAt?: string | null;
  signupIp?: string | null;
  lastIp?: string | null;
  stripeIdentitySessionId?: string | null;
  profile?: {
    username: string;
    fullName: string | null;
    avatar: string | null;
    standardUrl?: string | null;
    thumbnailUrl?: string | null;
    bio: string | null;
  } | null;
  posts: {
    id: string;
    caption: string | null;
    createdAt: string;
    type: string;
  }[];
  reports: { id: string; reason: string; status: string; createdAt: string }[];
  // Active strikes across the account's Profiles.
  strikeCount?: number;
  // Warnings and strikes of every Profile of the account, newest first.
  strikes?: AdminUserStrike[];
  // Every Profile of the person; a suspension applies to one of them.
  profiles?: AdminProfileStanding[];
  _count: {
    posts: number;
    comments: number;
    stories: number;
    liveStreams: number;
    followers: number;
    following: number;
    reportsAgainst: number;
  };
}

export interface AdminAudio {
  id: string;
  title: string;
  artist: string;
  url: string;
  thumbnailUrl?: string | null;
  duration: number;
  createdAt: string;
}

export interface WaitlistEntry {
  id: string;
  email: string;
  name: string | null;
  status: 'VALID' | 'REGISTERED';
  /** When they were told that accounts can be created. */
  toldOpenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WaitlistOpeningState {
  /** Whether sign-ups are open to everyone, or only to those invited. */
  open: boolean;
  /** Who is still to be told. */
  waiting: number;
}

export interface FirewallSignature {
  id: string;
  textPreview?: string | null;
  text?: string;
  category: string;
  createdAt: string;
}

export interface UserExperiment {
  id: string;
  userId: string;
  experimentKey: string;
  variant: string;
  createdAt: string;
  user: {
    id: string;
    profile: {
      username: string;
      avatar: string | null;
      fullName: string | null;
    } | null;
  } | null;
}

// What support sees about who wrote a ticket. It is read-only.
export interface AdminDispute {
  id: string;
  stripeDisputeId: string;
  amountCents: number;
  currency: string;
  // The provider's own values (e.g. fraudulent; needs_response, won, lost).
  reason: string;
  status: string;
  evidenceDueBy: string | null;
  openedAt: string;
  closedAt: string | null;
  // The account that paid; null while it is not known.
  user: { id: string; email: string } | null;
  transaction: {
    id: string;
    type: string;
    sender: { id: string; email: string } | null;
  } | null;
  // Lost, and what the person may buy is limited until staff settle it.
  stopsBuying: boolean;
}

// A refund the product could not make: staff make it by hand.
export interface AdminHandRefund {
  kind: HandRefundKind;
  id: string;
  // The most that is owed, VAT included.
  amountCents: number;
  currency: string;
  // Already back with the person: refunded by the provider, or by the bank.
  refundedCents: number;
  // Sent by staff, when it was not all.
  transferredCents: number;
  takenBackCents: number;
  reason: HandRefundReason;
  // Not while the bank decides a dispute of the payment.
  canSettle: boolean;
  since: string;
  payer: { id: string; email: string } | null;
  stripePaymentIntentId: string | null;
}

export interface SettleRefund {
  way: HandRefundWay;
  amountCents?: number;
  // What the list said was owed: with another figure it is refused.
  owedCents: number;
  note: string;
}

export interface AdminSubscription {
  id: string;
  status:
    | 'ACTIVE'
    | 'TRIALING'
    | 'PAST_DUE'
    | 'UNPAID'
    | 'INCOMPLETE'
    | 'CANCELLED'
    | 'EXPIRED';
  stripeSubscriptionId: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  createdAt: string;
  plan: { id: string; name: string; priceCents: number; currency: string };
  profile: {
    id: string;
    username: string;
    fullName: string | null;
    avatar: string | null;
  } | null;
  // Null once the account was deleted; the row is kept for tax records.
  user: { id: string; email: string } | null;
}

export interface AdminPlan {
  id: string;
  name: string;
  description: string | null;
  priceCents: number;
  yearlyPriceCents: number | null;
  currency: string;
  interval: string;
  features: string[];
  isActive: boolean;
  updatedAt: string;
}

export interface AdminPlanCatalogue {
  plans: AdminPlan[];
  /** The features the code acts on; a plan can only include these. */
  featureKeys: string[];
}

// What the Backoffice changes in a plan: whether it is on sale. What it
// includes and its price are the plan catalog's, in the code.
export type AdminPlanChanges = Pick<AdminPlan, 'isActive'>;

export interface AdminSupportAccount {
  userId: string;
  isActive: boolean;
  memberSince: string;
  identityVerified: boolean;
  plan: { name: string; renewsAt: string; cancelAtPeriodEnd: boolean } | null;
  profiles: {
    id: string;
    username: string;
    accountType: string;
    verificationLevel: string;
    banned: boolean;
    suspended: boolean;
  }[];
}

export interface AdminSupportMessage {
  id: string;
  authorKind: 'REQUESTER' | 'AGENT' | 'SYSTEM';
  // Empty for the system and for answers from before authors were stored.
  authorRef: string | null;
  visibility: 'PUBLIC' | 'INTERNAL';
  body: string;
  channel: 'PRODUCT' | 'EMAIL';
  createdAt: string;
}

export interface AdminSupportTicket {
  id: string;
  // Short number shown to requester and agent.
  reference?: number;
  email: string;
  subject: string;
  message: string;
  // ESCALATED: handed to moderation, which decides its report.
  status: 'OPEN' | 'WAITING' | 'RESOLVED' | 'CLOSED' | 'ESCALATED';
  // Only agents see these two.
  priority?: 'LOW' | 'NORMAL' | 'HIGH';
  assignedAgentRef?: string | null;
  // What the ticket is measured by. Empty for a ticket that is not measured.
  serviceLevel?: 'STANDARD' | 'PRIORITY';
  firstResponseDueAt?: string | null;
  firstRespondedAt?: string | null;
  resolutionDueAt?: string | null;
  // What the ticket is about, chosen by who wrote it.
  category: 'ACCOUNT' | 'PAYMENTS' | 'CONTENT' | 'OTHER';
  escalatedReport?: { id: string; status: string } | null;
  reply: string | null;
  createdAt: string;
  updatedAt: string;
  // No account is behind the ticket (sent without signing in, or its account
  // is gone): `user` is null and the address was never proven to be anyone's.
  withoutAccount?: boolean;
  user?: {
    id: string;
    email: string;
    profile?: {
      username: string;
      avatar: string | null;
      fullName?: string | null;
    } | null;
  } | null;
}

// One change of a ticket: what, from what to what, and who made it.
export interface AdminSupportEvent {
  id: string;
  kind: 'STATE' | 'TOPIC' | 'PRIORITY' | 'ASSIGNMENT' | 'HANDOVER';
  fromValue: string | null;
  toValue: string | null;
  actorKind: 'REQUESTER' | 'AGENT' | 'SYSTEM';
  // Empty for the system and for an answer from the team channel.
  actorRef: string | null;
  createdAt: string;
}

export interface AdminSupportTicketDetail extends AdminSupportTicket {
  messages: AdminSupportMessage[];
  events?: AdminSupportEvent[];
  // The names of the agents the ticket mentions, by reference.
  agents?: Record<string, string>;
  // What the requester thought of the answer, when they said.
  rating?: { score: 'GOOD' | 'BAD'; comment: string | null } | null;
}

// An answer kept for a repeated question: the agent's own, or shared.
export interface AdminSavedReply {
  id: string;
  title: string;
  body: string;
  shared: boolean;
  updatedAt: string;
}

// How one group of tickets was attended, in numbers.
export interface AdminServiceFigures {
  opened: number;
  solved: number;
  firstResponse: {
    answered: number;
    // Shares go from 0 to 1; null with nothing to measure.
    withinTarget: number | null;
    medianMinutes: number | null;
  };
  resolution: { withinTarget: number | null; medianMinutes: number | null };
  ratings: { count: number; good: number | null };
}

export interface AdminSupportFigures {
  days: 7 | 30;
  // Open tickets past their target, right now.
  pastTarget: number;
  total: AdminServiceFigures;
  standard: AdminServiceFigures;
  priority: AdminServiceFigures;
}

// An article of the help centre, in the list of who writes them.
export interface AdminArticleSummary {
  id: string;
  slug: string;
  topic: 'ACCOUNT' | 'PAYMENTS' | 'CONTENT' | 'OTHER';
  status: 'DRAFT' | 'PUBLISHED';
  position: number;
  usefulYes: number;
  usefulNo: number;
  updatedAt: string;
  // Its title in each language it has one.
  titles: Record<string, string>;
  // The languages it still lacks a title in.
  missing: string[];
}

export interface AdminArticle
  extends Omit<AdminArticleSummary, 'titles' | 'missing'> {
  // The languages an article is written in here.
  locales: string[];
  texts: { locale: string; title: string; body: string }[];
}

type ArticleTexts = { locale: string; title: string; body: string }[];

// An agent a ticket can be given to.
export interface AdminSupportAgent {
  ref: string;
  name: string;
}

export interface AdminFeatureFlag {
  id: string;
  key: string;
  name: string;
  description: string | null;
  isEnabled: boolean;
  percentage: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminWebhookEvent {
  id: string;
  provider: string;
  externalId: string;
  status: 'PENDING' | 'PROCESSED' | 'FAILED';
  createdAt: string;
  updatedAt: string;
  processedAt: string | null;
  payload?: unknown;
}

export interface AdminTransaction {
  id: string;
  type: string;
  amount: number;
  currency: string;
  status: 'PENDING' | 'COMPLETED' | 'FAILED' | 'REFUNDED' | 'DISPUTED';
  // Of amount, what went back to the buyer by refunds, and what the bank took
  // back in disputes.
  refundedCents: number;
  takenBackCents: number;
  description: string | null;
  createdAt: string;
  sender?: {
    email: string;
    profile?: { username: string } | null;
  } | null;
}

export interface TrustQueueAppeal {
  id: string;
  reason: string;
  status: string;
  targetType: string;
  createdAt: string;
  user?: {
    email: string;
    profile?: { username: string } | null;
  } | null;
}

export interface TrustQueueReport {
  id: string;
  reason: string;
  status: string;
  targetType: string;
  createdAt: string;
  assignedAdminId?: string | null;
  assignedAdmin?: {
    id: string;
    email: string;
    displayName: string;
  } | null;
  reporter?: {
    profile?: { username: string } | null;
  } | null;
}

export interface TrustQueueMttr {
  windowDays: number;
  resolvedCount: number;
  medianMs: number | null;
}

// Deprecated: Use TrustQueueMttr
export type TrustQueueReportMttr = TrustQueueMttr;

export interface TrustQueueResponse {
  reports: TrustQueueReport[];
  appeals: TrustQueueAppeal[];
  tickets: AdminSupportTicket[];
  counts: {
    reports: number;
    appeals: number;
    tickets: number;
    // Profiles the spam and bot detector sent for review.
    riskCases?: number;
  };
  reportMttr: TrustQueueMttr;
  appealMttr: TrustQueueMttr;
  ticketMttr: TrustQueueMttr;
}

export interface BroadcastMessage {
  subject: string;
  title: string;
  content: string;
  buttonText?: string;
  buttonUrl?: string;
}

// Who a broadcast goes to. With nothing chosen it goes to everyone.
export interface BroadcastAudience {
  locale?: 'en' | 'es';
  plan?: 'paying' | 'free';
}

// One broadcast: they leave in the background, some each day.
export interface BroadcastSend {
  id: string;
  subject: string;
  status: 'SENDING' | 'SENT' | 'STOPPED';
  // How many people it was for when it was started, and how many it has gone
  // out to.
  recipients: number;
  sent: number;
  // What narrowed it; empty when it went to everyone.
  audience: string[];
  sentBy: string | null;
  createdAt: string;
}

interface WeekCount {
  current: number;
  previous: number;
}

// Each part of the week is asked for by itself, with the permission of its
// section; an answer holds only the figures of its part.
export interface OverviewWeek {
  subscriptions?: WeekCount;
  disputes?: WeekCount;
  tickets?: WeekCount;
  promotions?: WeekCount;
}

// A line a staff member left on an account for the rest of the staff.
export interface StaffNote {
  id: string;
  body: string;
  createdAt: string;
  // None once the staff identity that wrote it is gone.
  author: string | null;
}

export interface AdminLiveStream {
  id: string;
  title: string | null;
  status: 'LIVE' | 'ENDED';
  viewerCount: number;
  startedAt: string;
  endedAt: string | null;
  hlsUrl: string | null;
  replayUrl: string | null;
  host?: {
    id: string;
    profile?: { username: string; avatar: string | null } | null;
  } | null;
  coHost?: {
    id: string;
    profile?: { username: string; avatar: string | null } | null;
  } | null;
}

export interface AdminSystemSetting {
  key: string;
  value: string;
  description: string | null;
  updatedAt: string;
  updatedBy: string;
}

export type RiskCaseStatus = 'OPEN' | 'DISMISSED' | 'ACTIONED';
export type RiskCaseDecision =
  'DISMISSED' | 'BOT_LABEL' | 'RESTRICTED' | 'SUSPENDED' | 'BANNED';
export type RiskSignalKey =
  | 'velocity'
  | 'repeatedText'
  | 'coordinatedText'
  | 'newAndHyperactive'
  | 'clusterSmall'
  | 'clusterLarge'
  | 'followRatio'
  | 'reports'
  | 'identityVerified';

export interface RiskSignal {
  key: RiskSignalKey;
  points: number;
  value: number;
}

// A Profile the spam and bot detector sent for staff review.
export interface AdminRiskCase {
  id: string;
  profileId: string;
  score: number;
  signals: RiskSignal[];
  status: RiskCaseStatus;
  restrictedUntil: string | null;
  decision: RiskCaseDecision | null;
  reviewedAt: string | null;
  createdAt: string;
  profile: {
    id: string;
    username: string;
    fullName: string | null;
    avatar: string | null;
    userId: string;
  };
  reviewedBy: { id: string; displayName: string } | null;
}

export interface AdminRiskCaseStats {
  open: number;
  reviewedLast90Days: number;
  actionedLast90Days: number;
  dismissedLast90Days: number;
  // Actioned share of reviewed cases; null before any review.
  precision: number | null;
}

export const adminApi = {
  getRiskCases: async (
    status: RiskCaseStatus = 'OPEN',
    page = 1,
    limit = 20,
  ) => {
    const { data } = await apiClient.get<PaginatedResponse<AdminRiskCase>>(
      'admin/risk-cases',
      { params: { status, page, limit } },
    );
    return data;
  },

  getRiskCaseStats: async () => {
    const { data } = await apiClient.get<AdminRiskCaseStats>(
      'admin/risk-cases/stats',
    );
    return data;
  },

  resolveRiskCase: async (
    id: string,
    decision: RiskCaseDecision,
    note?: string,
  ) => {
    const { data } = await apiClient.post<AdminRiskCase>(
      `admin/risk-cases/${id}/resolve`,
      { decision, note },
    );
    return data;
  },

  getStats: async (): Promise<AdminStats> => {
    const { data } = await apiClient.get<AdminStats>('/admin/stats');
    return data;
  },

  getEnhancedStats: async (): Promise<EnhancedStats> => {
    const { data } = await apiClient.get<EnhancedStats>(
      '/admin/stats/enhanced',
    );
    return data;
  },

  getSystemHealth: async (): Promise<SystemHealthResponse> => {
    const { data } = await apiClient.get<SystemHealthResponse>('/admin/health');
    return data;
  },

  getOperationsResources: async (): Promise<OperationsResources> => {
    const { data } = await apiClient.get<OperationsResources>(
      '/admin/operations/resources',
    );
    return data;
  },

  getOperationsWarehouse: async (): Promise<OperationsWarehouse> => {
    const { data } = await apiClient.get<OperationsWarehouse>(
      '/admin/operations/warehouse',
    );
    return data;
  },

  getOperationsCsp: async (): Promise<OperationsCspSummary> => {
    const { data } = await apiClient.get<OperationsCspSummary>(
      '/admin/operations/csp',
    );
    return data;
  },

  getOperationsOrphanFiles: async (): Promise<OperationsOrphanFiles> => {
    const { data } = await apiClient.get<OperationsOrphanFiles>(
      '/admin/operations/orphan-files',
    );
    return data;
  },

  getOperationsBackups: async (): Promise<OperationsBackups> => {
    const { data } = await apiClient.get<OperationsBackups>(
      '/admin/operations/backups',
    );
    return data;
  },

  getOperationsLives: async (): Promise<OperationsLives> => {
    const { data } = await apiClient.get<OperationsLives>(
      '/admin/operations/lives',
    );
    return data;
  },

  getActivityChart: (days = 14) =>
    apiClient.get<ActivityChartDay[]>('admin/stats/activity-chart', {
      params: { days },
    }),

  getTopUsers: () => apiClient.get<TopUser[]>('admin/stats/top-users'),

  // Users
  getUsers: (
    page = 1,
    limit = 50,
    search = '',
    status?: string,
    role?: string,
    kycStatus?: string,
  ) =>
    apiClient.get<PaginatedResponse<AdminUser>>('/admin/users', {
      params: { page, limit, search, status, role, kycStatus },
    }),

  getKycStats: () =>
    apiClient.get<{
      verified: number;
      pending: number;
      notStarted: number;
      total: number;
    }>('/admin/users/kyc/stats'),

  updateUserStatus: (
    userId: string,
    data: {
      verificationLevel?: string;
      accountType?: string;
      isActive?: boolean;
      role?: string;
    },
  ) => apiClient.patch(`admin/users/${userId}/status`, data),

  getUserDetail: (id: string) =>
    apiClient.get<AdminUserDetail>(`admin/users/${id}/detail`),

  // Suspends one Profile for a serious cause; the person's other Profiles
  // keep working.
  suspendProfile: (
    profileId: string,
    body: { cause: SuspensionCause; days: number; note: string },
  ) => apiClient.patch(`admin/profiles/${profileId}/suspend`, body),

  liftProfileSuspension: (profileId: string) =>
    apiClient.patch(`admin/profiles/${profileId}/lift-suspension`),

  // The notes the staff left on an account, newest first.
  // The notes a page at a time, newest first.
  getStaffNotesPage: (id: string, cursor?: string) =>
    apiClient.get<StaffListPage<StaffNote>>(`admin/users/${id}/notes/page`, {
      params: cursor ? { cursor } : undefined,
    }),

  addStaffNote: (id: string, body: string) =>
    apiClient.post<StaffNote>(`admin/users/${id}/notes`, { body }),

  // The sign-ins of an account, and the way back for whoever lost the second
  // step of one: started here, confirmed by the person, done after a wait.
  getUserSignIns: (id: string) =>
    apiClient.get<AdminSignIn[]>(`admin/users/${id}/sign-ins`),

  startTwoStepReset: (id: string, signInId: string, body: StartTwoStepReset) =>
    apiClient.post(
      `admin/users/${id}/sign-ins/${signInId}/second-step-reset`,
      body,
    ),

  stopTwoStepReset: (id: string, resetId: string) =>
    apiClient.post(`admin/users/${id}/second-step-resets/${resetId}/stop`),

  // How many devices the account is signed in on.
  getOpenSessions: (id: string) =>
    apiClient.get<{ open: number }>(`admin/users/${id}/sessions`),

  // Signs the account out everywhere, without sanctioning it.
  closeUserSessions: (id: string) =>
    apiClient.post<{ closed: number }>(`admin/users/${id}/sessions/close`),

  getLinkedAccounts: (id: string) =>
    apiClient.get<{
      clusterSize: number;
      accounts: Array<{
        id: string;
        username?: string | null;
        createdAt: string;
        emailConfirmed: boolean;
        identityVerified: boolean;
        botLabeled: boolean;
        strikeCount: number;
        isActive: boolean;
      }>;
    }>(`admin/users/${id}/linked-accounts`),

  getTrustScore: (id: string) =>
    apiClient.get<{
      score: number;
      factors: Array<{ key: string; delta: number; label: string }>;
    }>(`admin/users/${id}/trust-score`),

  applyBotLabel: (id: string, reason: string) =>
    apiClient.post(`admin/users/${id}/bot-label`, { reason }),

  clearBotLabel: (id: string) =>
    apiClient.delete(`admin/users/${id}/bot-label`),

  getSignupFunnel: () =>
    apiClient.get<{
      signups24h: number;
      emailVerifiedAmongSignups24h: number;
      emailVerifiedRate24h: number;
      turnstileFailures: number;
      emailForbidden: number;
    }>('admin/trust/funnel'),

  banUser: (id: string) => apiClient.patch(`admin/users/${id}/ban`),

  unbanUser: (id: string) => apiClient.patch(`admin/users/${id}/unban`),

  warnUser: (id: string, reason?: string) =>
    apiClient.patch(`admin/users/${id}/warn`, { reason }),

  suspendUser: (id: string, days: number, reason?: string) =>
    apiClient.patch(`admin/users/${id}/suspend`, { days, reason }),

  restoreUser: (id: string) => apiClient.patch(`admin/users/${id}/restore`),

  revokeUserKYC: (id: string) => apiClient.post(`admin/users/${id}/revoke-kyc`),

  syncUserKYC: (id: string) =>
    apiClient.post<{
      status: string;
      user?: {
        id: string;
        identityVerifiedAt?: string | null;
        stripeIdentitySessionId?: string | null;
      };
    }>(`admin/users/${id}/sync-kyc`),

  deleteUser: (id: string) => apiClient.delete(`admin/users/${id}`),

  exportUsersCSV: () =>
    apiClient.get('admin/users/export', { responseType: 'blob' }),

  // What came in during the last seven days against the seven before, for
  // the parts of the Backoffice home the staff member may see.
  getOverviewWeek: (part: 'payments' | 'support' | 'promotions') =>
    apiClient.get<OverviewWeek>(`/admin/overview/week/${part}`),

  // Posts
  getPosts: (
    page = 1,
    limit = 10,
    search?: string,
    type?: string,
    userId?: string,
    moderationStatus?: string,
  ) =>
    apiClient.get<PaginatedResponse<AdminPost>>('admin/posts', {
      params: { page, limit, search, type, userId, moderationStatus },
    }),

  deletePost: (id: string) => apiClient.delete(`admin/posts/${id}`),

  // Several at once, at most 50; asks for the second confirmation.
  bulkDeletePosts: (ids: string[]) =>
    apiClient.post<{ deleted: number; failed: number }>(
      'admin/posts/bulk-delete',
      { ids },
    ),

  bulkDeleteComments: (ids: string[]) =>
    apiClient.post<{ deleted: number; failed: number }>(
      'admin/comments/bulk-delete',
      { ids },
    ),

  exportPostsCSV: () =>
    apiClient.get('admin/posts/export', { responseType: 'blob' }),

  // Reports
  getReports: (
    page = 1,
    limit = 10,
    search?: string,
    status?: string,
    userId?: string,
    assignedAdminId?: string,
  ) =>
    apiClient.get<PaginatedResponse<AdminReport>>('admin/reports', {
      params: { page, limit, search, status, userId, assignedAdminId },
    }),

  updateReport: (
    id: string,
    data: { status: string; internalNotes?: string },
  ) => apiClient.patch(`admin/reports/${id}`, data),

  claimReport: (id: string) => apiClient.post(`admin/reports/${id}/claim`),

  unclaimReport: (id: string) => apiClient.post(`admin/reports/${id}/unclaim`),

  reassignReport: (id: string, toAdminId: string) =>
    apiClient.post(`admin/reports/${id}/reassign`, { toAdminId }),

  bulkUpdateReports: (ids: string[], status: string) =>
    apiClient.post<{ updated: number }>('admin/reports/bulk', { ids, status }),

  resolveReportWithPenalty: (id: string, action: 'IGNORE' | 'STRIKE' | 'BAN') =>
    apiClient.post(`admin/reports/${id}/resolve-penalty`, { action }),

  getTrustQueue: () => apiClient.get<TrustQueueResponse>('admin/trust/queue'),

  // Audit Logs
  getAuditLogs: (
    page = 1,
    limit = 50,
    filters?: {
      action?: string;
      search?: string;
      from?: string;
      to?: string;
      // What this staff member did.
      adminId?: string;
      // What was done to this account.
      userId?: string;
    },
  ) =>
    apiClient.get<PaginatedResponse<AuditLogEntry>>('admin/audit-logs', {
      params: { page, limit, ...filters },
    }),

  // The audit log as a file, with the filters of the list.
  exportAuditLogsCSV: (filters?: {
    action?: string;
    search?: string;
    adminId?: string;
    userId?: string;
  }) =>
    apiClient.get('admin/audit-logs/export', {
      params: filters,
      responseType: 'blob',
    }),

  // Hashtags
  getHashtags: (page = 1, limit = 20, search?: string, hiddenOnly = false) =>
    apiClient.get<PaginatedResponse<AdminHashtag>>('admin/hashtags', {
      params: { page, limit, search, ...(hiddenOnly && { status: 'hidden' }) },
    }),

  // Hides a hashtag from people, or shows it again.
  // The blocked domains a page at a time, in alphabetical order.
  getLinkDomainsPage: (search?: string, cursor?: string) =>
    apiClient.get<StaffListPage<BlockedLinkDomain>>('admin/link-domains/page', {
      params:
        search || cursor
          ? { ...(search && { search }), ...(cursor && { cursor }) }
          : undefined,
    }),

  blockLinkDomain: (domain: string, reason?: string) =>
    apiClient.post<BlockedLinkDomain>('admin/link-domains', {
      domain,
      ...(reason ? { reason } : {}),
    }),

  unblockLinkDomain: (id: string) =>
    apiClient.delete<{ id: string; domain: string }>(
      `admin/link-domains/${id}`,
    ),

  setHashtagHidden: (id: string, hidden: boolean) =>
    apiClient.patch<{ id: string; isHidden: boolean }>(`admin/hashtags/${id}`, {
      hidden,
    }),

  // Comments
  getComments: (
    page = 1,
    limit = 10,
    search?: string,
    userId?: string,
    moderationStatus?: string,
  ) =>
    apiClient.get<PaginatedResponse<AdminComment>>('admin/comments', {
      params: { page, limit, search, userId, moderationStatus },
    }),

  deleteComment: (id: string) => apiClient.delete(`admin/comments/${id}`),

  // Stories
  getStories: (
    page = 1,
    limit = 10,
    filters?: {
      moderationStatus?: string;
      expired?: 'true' | 'false';
      userId?: string;
      // Who published it, by handle or name, or the place it names.
      search?: string;
    },
  ) =>
    apiClient.get<PaginatedResponse<AdminStory>>('admin/stories', {
      params: { page, limit, ...filters },
    }),

  deleteStory: (id: string) => apiClient.delete(`admin/stories/${id}`),

  // Audio
  getAudio: (page = 1, limit = 10, search?: string) =>
    apiClient.get<PaginatedResponse<AdminAudio>>('admin/audio', {
      params: { page, limit, search },
    }),

  createAudio: (data: {
    title: string;
    artist: string;
    url: string;
    thumbnailUrl?: string;
    duration: number;
  }) => apiClient.post<AdminAudio>('admin/audio', data),

  updateAudio: (
    id: string,
    data: {
      title: string;
      artist: string;
      url: string;
      thumbnailUrl?: string;
      duration: number;
    },
  ) => apiClient.patch<AdminAudio>(`admin/audio/${id}`, data),

  deleteAudio: (id: string) => apiClient.delete(`admin/audio/${id}`),

  getWaitlist: (page = 1, limit = 10, search?: string) =>
    apiClient.get<PaginatedResponse<WaitlistEntry>>('admin/waitlist', {
      params: { page, limit, search },
    }),

  createWaitlist: (data: { email: string; name?: string }) =>
    apiClient.post<WaitlistEntry>('admin/waitlist', data),

  updateWaitlist: (id: string, data: Partial<WaitlistEntry>) =>
    apiClient.patch<WaitlistEntry>(`admin/waitlist/${id}`, data),

  getWaitlistOpening: () =>
    apiClient.get<WaitlistOpeningState>('admin/waitlist/opening'),

  /** Writes to as many as said, those who have waited longest first. */
  tellWaitlistOpen: (count: number) =>
    apiClient.post<{ told: number; failed: boolean; waiting: number }>(
      'admin/waitlist/opening',
      { count },
    ),

  deleteWaitlist: (id: string) => apiClient.delete(`admin/waitlist/${id}`),

  getWhoStays: () => apiClient.get<WhoStaysResults>('admin/stats/who-stays'),

  // The recurring monthly income as kept day by day, newest first.
  getRecurringIncomeHistory: (days = 30) =>
    apiClient.get<{ days: RecurringIncomeDay[] }>(
      'admin/analytics/monetization/history',
      { params: { days } },
    ),

  getMonetizationAnalytics: () =>
    apiClient.get<{
      activeMRR: number;
      totalSubscriptions: number;
      tierDistribution: {
        // Missing from a server older than the Plus plan.
        PLUS?: number;
        // The Creator plan, and Elite Creator before it.
        ELITE: number;
        BUSINESS: number;
        // No longer sold, kept by who holds them.
        VERIFIED?: number;
        PREMIUM: number;
        STUDIO_PRO?: number;
      };
      subscriptionGrowth: number;
      activeRetentionRate?: number | null;
    }>('admin/analytics/monetization'),

  // Promotions
  getPromotions: (page = 1, limit = 10, status?: string, search?: string) =>
    apiClient.get('/admin/promotions', {
      params: { page, limit, status, search },
    }),

  rejectPromotion: (id: string, rule: PromotionRejectionRule, reason: string) =>
    apiClient.patch(`/admin/promotions/${id}`, {
      status: 'REJECTED',
      rule,
      reason,
    }),

  // Communications. Sent again with the same id, it is not started twice. The
  // answer has another id when one that says the same is still being sent.
  sendBroadcast: (
    data: BroadcastMessage & BroadcastAudience & { id: string },
  ) =>
    apiClient.post<{ id: string; recipients: number }>('admin/broadcast', data),

  // Sends it to nobody else.
  stopBroadcast: (id: string) => apiClient.post(`admin/broadcast/${id}/stop`),

  // How many people a broadcast reaches, for the audience chosen, and how many
  // of them it goes out to in a day.
  getBroadcastRecipients: (audience: BroadcastAudience = {}) =>
    apiClient.get<{ count: number; aDay: number }>(
      'admin/broadcast/recipients',
      { params: audience },
    ),

  // The message as written, only to the staff member who is signed in.
  sendBroadcastTest: (data: BroadcastMessage) =>
    apiClient.post<{ sentTo: string }>('admin/broadcast/test', data),

  // The broadcasts started so far, newest first.
  getBroadcastHistory: (page = 1, limit = 10) =>
    apiClient.get<PaginatedResponse<BroadcastSend>>('admin/broadcast/history', {
      params: { page, limit },
    }),

  // Moderation
  getModerationQueue: (page = 1, limit = 10, type?: string, search?: string) =>
    apiClient.get<PaginatedResponse<AdminModerationItem>>(
      'admin/moderation/queue',
      {
        params: { page, limit, type, search },
      },
    ),

  updateModerationStatus: (
    type: 'POST' | 'STORY' | 'COMMENT',
    id: string,
    status: 'VISIBLE' | 'HIDDEN' | 'REMOVED',
    note?: string,
  ) => apiClient.patch(`admin/moderation/${type}/${id}`, { status, note }),

  // Firewall
  getFirewallRules: (page = 1, limit = 20, search?: string) =>
    apiClient.get<PaginatedResponse<AdminModerationRule>>(
      'admin/firewall/rules',
      {
        params: { page, limit, search },
      },
    ),

  createFirewallRule: (data: {
    keyword: string;
    action: string;
    isActive?: boolean;
  }) => apiClient.post<AdminModerationRule>('admin/firewall/rules', data),

  updateFirewallRule: (
    id: string,
    data: { action?: string; isActive?: boolean },
  ) => apiClient.patch<AdminModerationRule>(`admin/firewall/rules/${id}`, data),

  deleteFirewallRule: (id: string) =>
    apiClient.delete(`admin/firewall/rules/${id}`),

  getFirewallSignatures: (page = 1, limit = 20) =>
    apiClient.get<PaginatedResponse<FirewallSignature>>('admin/firewall', {
      params: { page, limit },
    }),

  addFirewallSignature: (text: string, category: string) =>
    apiClient.post('admin/firewall', { text, category }),

  deleteFirewallSignature: (id: string) =>
    apiClient.delete(`admin/firewall/${id}`),

  // User Experiments (A/B Testing)
  getUserExperiments: (page = 1, limit = 20, search?: string) =>
    apiClient.get<PaginatedResponse<UserExperiment>>(
      'admin/experiments/users',
      {
        params: { page, limit, search },
      },
    ),

  assignUserExperiment: (
    userId: string,
    experimentKey: string,
    variant: string,
  ) =>
    apiClient.post<UserExperiment>('admin/experiments/users', {
      userId,
      experimentKey,
      variant,
    }),

  removeUserExperiment: (id: string) =>
    apiClient.delete(`admin/experiments/users/${id}`),

  // Support tickets
  getSupportTickets: (
    page = 1,
    limit = 20,
    status?: string,
    category?: string,
    // Whose tickets and of which priority.
    team: {
      assignment?: 'mine' | 'unassigned';
      priority?: string;
      // Only the open tickets past their target.
      target?: 'past';
    } = {},
  ) =>
    apiClient.get<PaginatedResponse<AdminSupportTicket>>(
      'admin/support/tickets',
      { params: { page, limit, status, category, ...team } },
    ),

  // Saved replies: the shared ones and the agent's own.
  getSavedReplies: () =>
    apiClient.get<AdminSavedReply[]>('admin/support/saved-replies'),
  createSavedReply: (data: { title: string; body: string; shared?: boolean }) =>
    apiClient.post<AdminSavedReply>('admin/support/saved-replies', data),
  updateSavedReply: (id: string, data: { title?: string; body?: string }) =>
    apiClient.patch<AdminSavedReply>(`admin/support/saved-replies/${id}`, data),
  deleteSavedReply: (id: string) =>
    apiClient.delete<{ deleted: boolean }>(`admin/support/saved-replies/${id}`),

  // How fast and how well support answered; only for who leads the team.
  getSupportFigures: (days: 7 | 30) =>
    apiClient.get<AdminSupportFigures>('admin/support/tickets/figures', {
      params: { days },
    }),

  // The help centre, for who leads support.
  getArticles: () =>
    apiClient.get<AdminArticleSummary[]>('admin/support/articles'),
  getArticle: (id: string) =>
    apiClient.get<AdminArticle>(`admin/support/articles/${id}`),
  createArticle: (data: {
    slug: string;
    topic: AdminArticle['topic'];
    position: number;
    texts: ArticleTexts;
  }) => apiClient.post<AdminArticle>('admin/support/articles', data),
  updateArticle: (
    id: string,
    data: {
      topic?: AdminArticle['topic'];
      position?: number;
      texts?: ArticleTexts;
    },
  ) => apiClient.patch<AdminArticle>(`admin/support/articles/${id}`, data),
  publishArticle: (id: string) =>
    apiClient.post<AdminArticle>(`admin/support/articles/${id}/publish`),
  takeBackArticle: (id: string) =>
    apiClient.post<AdminArticle>(`admin/support/articles/${id}/take-back`),
  deleteArticle: (id: string) =>
    apiClient.delete<{ deleted: boolean }>(`admin/support/articles/${id}`),

  // The agents a ticket can be given to.
  getSupportAgents: () =>
    apiClient.get<AdminSupportAgent[]>('admin/support/tickets/agents'),

  // Takes the ticket (the agent's own reference) or lets go of it (null).
  assignSupportTicket: (id: string, agentRef: string | null) =>
    apiClient.post<AdminSupportTicket>(
      `admin/support/tickets/${id}/assignment`,
      { agentRef },
    ),

  updateSupportTicket: (
    id: string,
    data: {
      status?: 'OPEN' | 'RESOLVED' | 'CLOSED';
      reply?: string;
      priority?: 'LOW' | 'NORMAL' | 'HIGH';
    },
  ) => apiClient.patch<AdminSupportTicket>(`admin/support/tickets/${id}`, data),

  // One ticket with its whole conversation, internal notes included.
  getSupportTicket: (id: string) =>
    apiClient.get<AdminSupportTicketDetail>(`admin/support/tickets/${id}`),

  // An answer the requester receives, or an internal note only agents see.
  addSupportMessage: (
    id: string,
    data: {
      body: string;
      visibility: 'PUBLIC' | 'INTERNAL';
      status?: 'OPEN' | 'WAITING' | 'RESOLVED';
    },
  ) =>
    apiClient.post<AdminSupportTicketDetail>(
      `admin/support/tickets/${id}/messages`,
      data,
    ),

  // Hands the ticket to moderation: a report in the trust queues.
  escalateSupportTicket: (id: string) =>
    apiClient.post<AdminSupportTicket>(`admin/support/tickets/${id}/escalate`),

  // Read-only: plan and standing of who wrote the ticket.
  getSupportTicketAccount: (id: string) =>
    apiClient.get<AdminSupportAccount | null>(
      `admin/support/tickets/${id}/account`,
    ),

  // The refunds left to staff, and how each was settled.
  getHandRefunds: (page?: number, limit?: number) =>
    apiClient.get<PaginatedResponse<AdminHandRefund>>('admin/refunds', {
      params: { page, limit },
    }),
  settleHandRefund: (kind: HandRefundKind, id: string, body: SettleRefund) =>
    apiClient.post(`admin/refunds/${kind}/${id}/settle`, body),

  // Disputes mirrored from the payment provider.
  getDisputes: (params: {
    page?: number;
    limit?: number;
    state?: 'open' | 'closed';
  }) =>
    apiClient.get<
      PaginatedResponse<AdminDispute> & { meta: { openCount: number } }
    >('admin/disputes', { params }),
  settleDispute: (id: string, note: string) =>
    apiClient.post(`admin/disputes/${id}/settle`, { note }),

  // Platform plan subscriptions. Read only.
  getSubscriptions: (params: {
    page?: number;
    limit?: number;
    status?: string;
    planId?: string;
    search?: string;
  }) =>
    apiClient.get<PaginatedResponse<AdminSubscription>>('admin/subscriptions', {
      params,
    }),

  // Plan catalogue: what each platform plan includes. Prices are read-only.
  getPlans: () => apiClient.get<AdminPlanCatalogue>('admin/plans'),

  // Saving asks for a recent identity confirmation (authenticator code).
  updatePlan: (id: string, changes: AdminPlanChanges) =>
    apiClient.patch<AdminPlan>(`admin/plans/${id}`, changes),

  // Feature flags
  getFeatureFlags: () =>
    apiClient.get<AdminFeatureFlag[]>('admin/feature-flags'),

  upsertFeatureFlag: (
    key: string,
    data: {
      name?: string;
      description?: string;
      isEnabled?: boolean;
      percentage?: number;
    },
  ) => apiClient.put<AdminFeatureFlag>(`admin/feature-flags/${key}`, data),

  deleteFeatureFlag: (key: string) =>
    apiClient.delete(`admin/feature-flags/${key}`),

  // Whether ads make people leave: totals of the two groups of the test.
  getAdRetention: () =>
    apiClient.get<AdRetention>('admin/experiments/retention'),

  // Webhook events
  getWebhookEvents: (page = 1, limit = 20, status?: string) =>
    apiClient.get<PaginatedResponse<AdminWebhookEvent>>('admin/webhooks', {
      params: { page, limit, status },
    }),

  getWebhookEvent: (id: string) =>
    apiClient.get<AdminWebhookEvent>(`admin/webhooks/${id}`),

  replayWebhookEvent: (id: string) =>
    apiClient.post<AdminWebhookEvent>(`admin/webhooks/${id}/replay`),

  getTransactions: (page = 1, limit = 20, status?: string, search?: string) =>
    apiClient.get<PaginatedResponse<AdminTransaction>>('admin/transactions', {
      params: { page, limit, status, search },
    }),

  getLiveStreams: (page = 1, limit = 20, status?: string, userId?: string) =>
    apiClient.get<PaginatedResponse<AdminLiveStream>>('admin/live', {
      params: { page, limit, status, userId },
    }),

  endLiveStream: (id: string) =>
    apiClient.post<AdminLiveStream>(`admin/live/${id}/end`),

  // Ends it on air, or takes its recording down.
  removeLive: (id: string) =>
    apiClient.delete<{ success: boolean }>(`admin/live/${id}`),

  // Tells the host of a broadcast on air what is wrong, with a reason.
  warnLiveHost: (id: string, reason: string) =>
    apiClient.post<{ success: boolean }>(`admin/live/${id}/warn`, { reason }),

  // System Settings
  getSystemSettings: () =>
    apiClient
      .get<AdminSystemSetting[]>('admin/settings')
      .then((res) => res.data),

  updateSystemSettings: (
    updates: { key: string; value: string; description?: string }[],
  ) => apiClient.patch('admin/settings', { updates }).then((res) => res.data),

  // Admin Panel operators (AdminIdentity)
  getOperators: (page = 1, limit = 20, search?: string, status?: string) =>
    apiClient.get<PaginatedResponse<AdminOperator>>('admin/operators', {
      params: { page, limit, search, status },
    }),

  getOperatorRoles: () =>
    apiClient.get<AdminOperatorRoleOption[]>('admin/operators/roles'),

  getOperator: (id: string) =>
    apiClient.get<AdminOperator>(`admin/operators/${id}`),

  createOperator: (data: {
    email: string;
    displayName: string;
    roleIds: string[];
    accessExpiresAt?: string;
  }) => apiClient.post<AdminOperator>('admin/operators', data),

  // When an identity stops working (null: it does not). Extends an external
  // reviewer's access.
  setOperatorAccessExpiry: (id: string, accessExpiresAt: string | null) =>
    apiClient.patch<AdminOperator>(`admin/operators/${id}/access-expiry`, {
      accessExpiresAt,
    }),

  updateOperatorStatus: (id: string, status: 'ACTIVE' | 'DISABLED') =>
    apiClient.patch<AdminOperator>(`admin/operators/${id}/status`, { status }),

  replaceOperatorRoles: (id: string, roleIds: string[]) =>
    apiClient.put<AdminOperator>(`admin/operators/${id}/roles`, { roleIds }),

  resetOperatorMfa: (id: string) =>
    apiClient.post<AdminOperator>(`admin/operators/${id}/reset-mfa`),

  unlockOperator: (id: string) =>
    apiClient.post<AdminOperator>(`admin/operators/${id}/unlock`),

  // Sends a new link to enrol the authenticator to the operator's email.
  sendOperatorEnrolmentLink: (id: string) =>
    apiClient.post<{ sent: boolean }>(`admin/operators/${id}/enrolment-link`),

  // A code to enrol the authenticator, handed over in person; shown once.
  issueOperatorEnrolmentCode: (id: string) =>
    apiClient.post<{ code: string; expiresInHours: number }>(
      `admin/operators/${id}/enrolment-code`,
    ),
};
