/**
 * The Ads Manager: the owner of a Business Profile with a verified company
 * writes campaigns, each with its ad sets (where, when and for how much) and
 * the ads of each set (a published post of the Profile). Every amount is in
 * integer cents of euro, before VAT.
 */

/** What a campaign is for. Mirrors AdObjective in the database. */
export const AD_OBJECTIVES = [
  'REACH',
  'PROFILE_VISITS',
  'LINK_CLICKS',
  'MESSAGES',
] as const;

export type AdObjective = (typeof AD_OBJECTIVES)[number];

/** Where a campaign stands. Mirrors AdCampaignStatus in the database. */
export const AD_CAMPAIGN_STATUSES = [
  'DRAFT',
  'IN_REVIEW',
  'ACTIVE',
  'PAUSED',
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
] as const;

export type AdCampaignStatus = (typeof AD_CAMPAIGN_STATUSES)[number];

/** Whether a budget is for each day or for all of them. */
export const AD_BUDGET_TYPES = ['DAILY', 'TOTAL'] as const;

export type AdBudgetType = (typeof AD_BUDGET_TYPES)[number];

/** Where an ad may show. Mirrors AdPlacement in the database. */
export const AD_PLACEMENTS = ['FEED', 'FRAMES', 'STORIES'] as const;

export type AdPlacement = (typeof AD_PLACEMENTS)[number];

/** The views one cent buys: 5 euros for every thousand, before VAT. */
export const AD_VIEWS_PER_CENT = 2;

/** The views a budget buys, from its cents before VAT. */
export function adViewsForBudget(budgetCents: number): number {
  return budgetCents * AD_VIEWS_PER_CENT;
}

/** The least and the most an ad set spends a day, on average. */
export const AD_DAILY_BUDGET_MIN_CENTS = 100;
export const AD_DAILY_BUDGET_MAX_CENTS = 100_000;

/** The most a whole campaign costs, all its ad sets together. */
export const AD_CAMPAIGN_COST_MAX_CENTS = 1_000_000;

/** The least it costs to make the budget of a paid campaign larger. */
export const AD_BUDGET_RAISE_MIN_CENTS = 100;

/** The most days an ad set runs, its first and its last included. */
export const AD_SET_DAYS_MAX = 90;

/** How far ahead of today an ad set may start, in days. */
export const AD_SET_START_DAYS_AHEAD_MAX = 180;

/** The most drafts a Profile keeps, ad sets in a campaign and ads in a set. */
export const AD_CAMPAIGN_DRAFTS_MAX = 100;
export const AD_SETS_PER_CAMPAIGN_MAX = 10;
export const ADS_PER_AD_SET_MAX = 10;

/** The longest name of a campaign, an ad set or an ad. */
export const AD_NAME_MAX_LENGTH = 100;

/** The longest name of who pays for an ad. */
export const AD_PAYER_NAME_MAX_LENGTH = 200;

/** The longest address an ad leads to. */
export const AD_DESTINATION_URL_MAX_LENGTH = 2048;

/**
 * The wording of the advertising terms accepted with each payment. It changes
 * with the text (legal.ad_terms in the app): a payment asked for with another
 * version is refused, so the app shows the new text first. It is the day the
 * text was approved.
 */
export const AD_TERMS_VERSION = '2026-12-28';

/** The longest parts of the billing address of a company. */
export const AD_BILLING_LINE_MAX_LENGTH = 200;
export const AD_BILLING_CITY_MAX_LENGTH = 100;
export const AD_BILLING_POSTAL_CODE_MAX_LENGTH = 20;

/** Where a payment of a campaign stands. Mirrors AdPaymentStatus. */
export const AD_PAYMENT_STATUSES = [
  'PENDING',
  'PAID',
  'CANCELLED',
  'NOT_APPLIED',
] as const;

export type AdPaymentStatus = (typeof AD_PAYMENT_STATUSES)[number];

/**
 * What a draft still lacks to be ready, or has and may not:
 *
 * - NO_AD_SETS: the campaign has none.
 * - AD_SET_WITHOUT_ADS: one of its ad sets has no ad.
 * - START_DAY_PASSED: an ad set starts before today.
 * - TOPIC_NOT_AVAILABLE: an ad set is aimed at a topic ads no longer use.
 * - POST_NOT_AVAILABLE: the post of an ad is gone, or may not be advertised
 *   any more.
 * - POLITICAL_AD: an ad was declared political; CircleSfera shows none.
 * - DESTINATION_MISSING: an ad of a campaign for clicks on a link has no
 *   link.
 * - COST_OVER_LIMIT: the campaign costs more than AD_CAMPAIGN_COST_MAX_CENTS.
 */
export const AD_CAMPAIGN_PROBLEMS = [
  'NO_AD_SETS',
  'AD_SET_WITHOUT_ADS',
  'START_DAY_PASSED',
  'TOPIC_NOT_AVAILABLE',
  'POST_NOT_AVAILABLE',
  'POLITICAL_AD',
  'DESTINATION_MISSING',
  'COST_OVER_LIMIT',
] as const;

export type AdCampaignProblem = (typeof AD_CAMPAIGN_PROBLEMS)[number];

/** What staff decided about an ad. Mirrors AdReviewStatus in the database. */
export const AD_REVIEW_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;

export type AdReviewStatus = (typeof AD_REVIEW_STATUSES)[number];

/**
 * The rule a rejected ad or promotion breaks: one for each rule of the
 * advertising terms, and the age asked for to pay for a promotion. Mirrors
 * AdRejectionRule in the database.
 */
export const AD_REJECTION_RULES = [
  'ILLEGAL',
  'WEAPONS',
  'DRUGS',
  'TOBACCO',
  'MEDICINES',
  'ALCOHOL',
  'GAMBLING',
  'SEXUAL',
  'POLITICAL',
  'MISLEADING',
  'MALWARE',
  'IMPERSONATION',
  'MINORS',
  'RISKY_FINANCE',
  'CRYPTO',
  'PERSONAL_ATTRIBUTES',
  'DESTINATION',
  'PAYER',
  'COMMUNITY_GUIDELINES',
  'BUYER_UNDER_18',
] as const;

export type AdRejectionRule = (typeof AD_REJECTION_RULES)[number];

/**
 * The rules staff can name to reject the ad of a campaign: it is of a verified
 * company, so the age of whoever pays says nothing of the ad.
 */
export type CampaignAdRejectionRule = Exclude<
  AdRejectionRule,
  'BUYER_UNDER_18'
>;
export const CAMPAIGN_AD_REJECTION_RULES = AD_REJECTION_RULES.filter(
  (rule): rule is CampaignAdRejectionRule => rule !== 'BUYER_UNDER_18',
);

/**
 * The rules staff can name to reject a promotion: all but the one of not
 * saying who pays, which only a campaign declares.
 */
export type PromotionRejectionRule = Exclude<AdRejectionRule, 'PAYER'>;
export const PROMOTION_REJECTION_RULES = AD_REJECTION_RULES.filter(
  (rule): rule is PromotionRejectionRule => rule !== 'PAYER',
);

/** How long the facts of a rejection are, at least and at most. */
export const AD_REJECTION_REASON_MIN_LENGTH = 10;
export const AD_REJECTION_REASON_MAX_LENGTH = 500;

/**
 * Why staff cannot approve an ad now, whatever they think of it:
 *
 * - CAMPAIGN_DISPUTED: the bank disputes, or took back, its payment.
 * - ADVERTISER_NOT_ALLOWED: the Profile no longer meets what advertising
 *   asks for (banned, suspended, or its company no longer verified).
 * - POST_NOT_AVAILABLE: its post is gone, or may not be advertised.
 * - POLITICAL_AD: it was declared political.
 */
export const AD_APPROVAL_BLOCKERS = [
  'CAMPAIGN_DISPUTED',
  'ADVERTISER_NOT_ALLOWED',
  'POST_NOT_AVAILABLE',
  'POLITICAL_AD',
] as const;

export type AdApprovalBlocker = (typeof AD_APPROVAL_BLOCKERS)[number];

/**
 * Why a Profile cannot write campaigns, the first that applies in this order:
 *
 * - NOT_OWNER: the session is not of the Profile's owner.
 * - PROFILE_RESTRICTED: the Profile is banned or suspended.
 * - ACCESS_WITHDRAWN: staff withdrew the person's access to advertising.
 * - BUSINESS_PROFILE_REQUIRED: it is not a Business Profile.
 * - COMPANY_NOT_VERIFIED: it does not show the verified company mark now.
 */
export const ADS_ACCESS_REFUSALS = [
  'NOT_OWNER',
  'PROFILE_RESTRICTED',
  'ACCESS_WITHDRAWN',
  'BUSINESS_PROFILE_REQUIRED',
  'COMPANY_NOT_VERIFIED',
] as const;

export type AdsAccessRefusal = (typeof ADS_ACCESS_REFUSALS)[number];

/** What GET /campaigns/access answers. */
export interface AdsAccess {
  /** Whether the Ads Manager is open at all. */
  open: boolean;
  /** Whether the Profile in use meets what writing a campaign asks for. */
  allowed: boolean;
  /** Why it does not; null when it does. */
  reason: AdsAccessRefusal | null;
  /** With ACCESS_WITHDRAWN, what staff said; it may be appealed once. */
  withdrawal: AdAccessWithdrawal | null;
}

/** Why staff withdraw a person's access to advertising. */
export const AD_ACCESS_WITHDRAWAL_REASONS = [
  'TERMS_BROKEN',
  'FRAUD',
  'PAYMENT_TAKEN_BACK',
  'AUTHORITY',
] as const;

export type AdAccessWithdrawalReason =
  (typeof AD_ACCESS_WITHDRAWAL_REASONS)[number];

/** A withdrawal in force, as the person reads it. */
export interface AdAccessWithdrawal {
  id: string;
  reason: AdAccessWithdrawalReason;
  /** As staff wrote it. */
  explanation: string;
  withdrawnAt: string;
}

/** The same in the list of staff. */
export interface AdAccessWithdrawalItem extends AdAccessWithdrawal {
  /** Of the Profile that was told; null once it is erased. */
  username: string | null;
}

/** What POST /admin/creatives/withdrawals takes. */
export interface WithdrawAdAccessInput {
  profileId: string;
  reason: AdAccessWithdrawalReason;
  explanation: string;
}

/** How the review of an ad stands, as its owner reads it. */
export interface AdReviewView {
  status: AdReviewStatus;
  /** When it was decided; null while it waits. */
  reviewedAt: string | null;
  /** Only of a rejection: the rule it breaks and the facts. */
  rejectionRule: AdRejectionRule | null;
  rejectionReason: string | null;
}

/**
 * The languages an ad or a promotion can be aimed at: those of the app. A
 * person is shown only what is aimed at the one they use it in.
 */
export const AD_LANGUAGES = ['es', 'en'] as const;

export type AdLanguage = (typeof AD_LANGUAGES)[number];

/** Why one ad is shown to one person: only what is true for them. */
export interface AdReasons {
  /** The language they use the app in, when it is not aimed at them all. */
  language: AdLanguage | null;
  /** The country it is aimed at, when it is; ISO 3166-1 alpha-2. */
  country: string | null;
  /** The topics it is aimed at that the person chose as an interest. */
  interests: string[];
  /**
   * Whether it is for what they are watching, when it is for no interest of
   * theirs. Not which topic it is about: the topic of a post is told to nobody.
   */
  context: boolean;
}

/** What comes with a post that is shown as an ad. */
export interface ShownAd {
  id: string;
  /** Where it is shown: said again when it is seen or opened. */
  placement: AdPlacement;
  objective: AdObjective;
  /** The legal name of the verified company it is shown for. */
  advertiser: string;
  /** Who pays for it, when it is somebody else. */
  payer: string | null;
  /** Where it leads, https only; null unless it is for clicks on a link. */
  destinationUrl: string | null;
  reasons: AdReasons;
}

/** Of fewer people than these, an advertiser is told no figure. */
export const AD_FIGURES_MIN_PEOPLE = 100;

/** What a group of views adds up to. Money in integer cents of euro. */
export interface AdFigures {
  views: number;
  clicks: number;
  spentCents: number;
}

/**
 * What a campaign got for its money. A figure is null when it is of fewer
 * people than AD_FIGURES_MIN_PEOPLE, or would tell another that is; the views
 * of the whole campaign and their cost are always told. How many people there
 * are is also null when it cannot be counted, as in a very long campaign.
 */
export interface AdCampaignFigures {
  views: number;
  spentCents: number;
  /** How many people saw any of its ads. */
  people: number | null;
  clicks: number | null;
  byAd: { adId: string; people: number | null; figures: AdFigures | null }[];
  byPlacement: { placement: AdPlacement; figures: AdFigures | null }[];
  /** The latest first; YYYY-MM-DD, in universal time. */
  byDay: { day: string; figures: AdFigures | null }[];
}

/**
 * The switch of the test on whether ads make people leave. Its percentage is
 * of the people who are shown nothing that is paid for.
 */
export const AD_RETENTION_FLAG = 'ads_withheld';

/**
 * Whoever comes back from the first of these days after they came in counts;
 * it is looked at once the last one is over.
 */
export const AD_RETENTION_FROM_DAY = 30;
export const AD_RETENTION_TO_DAY = 36;

export interface AdRetentionGroup {
  /** How many are in it. */
  people: number;
  /** Of those, the ones who have had the time to come back. */
  counted: number;
  cameBack: number;
}

/** What GET /admin/experiments/retention answers. */
export interface AdRetention {
  withAds: AdRetentionGroup;
  withoutAds: AdRetentionGroup;
  /**
   * How many more of every hundred came back with ads than without, and
   * between what it may really be, 95 of every 100 times; null while too few
   * people have been counted.
   */
  difference: { points: number; low: number; high: number } | null;
}

/** One ad between stories each time this many people's have been watched. */
export const PEOPLE_BETWEEN_STORY_ADS = 3;
/** The most ads asked for at once to show between stories. */
export const ADS_BETWEEN_STORIES_MAX = 10;

/** The most advertisers one person can hide. */
export const HIDDEN_ADVERTISERS_MAX = 1000;

/** An advertiser the person asked not to see. */
export interface HiddenAdvertiser {
  profileId: string;
  username: string;
  avatar: string | null;
  hiddenAt: string;
}

/** What is seen of a post in a list. */
export interface AdPostView {
  type: string;
  caption: string | null;
  /** Its first picture, or the cover of its video; null without one. */
  thumbnailUrl: string | null;
}

/** What GET /campaigns/posts answers: the posts that may be advertised. */
export interface AdPostPage {
  data: Array<AdPostView & { id: string }>;
  /** The cursor of the next page; absent on the last one. */
  nextCursor?: string;
}

/** An ad, as its owner reads it. */
export interface AdView {
  id: string;
  name: string;
  /** The post it shows; null once the post is erased. */
  postId: string | null;
  /** Null too once the post was removed, deleted or archived. */
  post: AdPostView | null;
  /** Where it leads, only in a campaign for clicks on a link. */
  destinationUrl: string | null;
  /** Who pays, when it is not the verified company. */
  payerName: string | null;
  political: boolean;
  /** When the political answer was given or last changed (ISO 8601). */
  politicalDeclaredAt: string;
  /** Null until its campaign is paid: nobody reviews a draft. */
  review: AdReviewView | null;
  createdAt: string;
  updatedAt: string;
}

/** An ad set, as its owner reads it. */
export interface AdSetView {
  id: string;
  name: string;
  budgetType: AdBudgetType;
  budgetCents: number;
  /** The first and the last day it runs, both included (YYYY-MM-DD, UTC). */
  startsOn: string;
  endsOn: string;
  days: number;
  /**
   * What it costs in all, before VAT. A daily budget made larger once paid is
   * charged only for the days that were left, so it is not always the budget
   * times the days.
   */
  costCents: number;
  /** ISO 3166-1 alpha-2 codes; empty for everywhere. */
  countries: string[];
  /** Those the people it reaches use the app in; empty for any. */
  languages: AdLanguage[];
  /** Keys of AD_INTEREST_TOPICS; empty for any. */
  topics: string[];
  placements: AdPlacement[];
  createdAt: string;
  updatedAt: string;
  ads: AdView[];
}

/**
 * Where the company is, as its invoice says. Its country is not asked: it is
 * the one its verification proved, and it decides the VAT.
 */
export interface AdBillingAddress {
  line1: string;
  line2?: string;
  city: string;
  /** Left out only where the country has none. */
  postalCode?: string;
  /** The province, region or state, where the country uses one. */
  state?: string;
}

/** What POST /campaigns/:id/payment is given. */
export interface PayAdCampaignInput {
  /** AD_TERMS_VERSION: the wording the person read and accepts. */
  termsVersion: string;
  address: AdBillingAddress;
}

/** The larger budget wanted for an ad set, of the kind it has. */
export interface AdSetLargerBudget {
  id: string;
  /** Integer cents of euro, before VAT, for a day or for all of them. */
  budgetCents: number;
}

/**
 * What POST /campaigns/:id/budget is given, to make the budget of a paid
 * campaign larger. It answers as a payment does, and nothing changes until it
 * is paid.
 */
export interface RaiseAdBudgetInput extends PayAdCampaignInput {
  /** Only the ad sets that change. */
  adSets: AdSetLargerBudget[];
}

/** What it answers: the page of the payment provider to pay on. */
export interface AdCheckout {
  paymentId: string;
  url: string;
}

/** What GET /campaigns/:id/payments/:paymentId/invoice answers. */
export interface AdInvoiceLink {
  url: string;
}

/** What is given back of a payment once its campaign is over. */
export interface AdRefundView {
  /**
   * DUE: worked out, and on its way. MADE: given back. BY_HAND: it could not
   * be given back to the card, and staff do it some other way.
   */
  status: 'DUE' | 'MADE' | 'BY_HAND';
  /** Integer cents of euro, before VAT. */
  budgetCents: number;
  /** What was given back, VAT included; null until it is. */
  totalCents: number | null;
  /** Whether GET /campaigns/:id/payments/:paymentId/credit-note has it. */
  hasCreditNote: boolean;
}

/** The budget of an ad set that a payment makes larger. */
export interface AdBudgetRaiseView {
  adSetId: string;
  fromCents: number;
  toCents: number;
}

/** A payment of a campaign, as its owner reads it. */
export interface AdPaymentView {
  id: string;
  /** Never CANCELLED: what was not paid is not listed. */
  status: Exclude<AdPaymentStatus, 'CANCELLED'>;
  /** Integer cents of euro, before VAT. */
  budgetCents: number;
  /** Empty when it pays the whole campaign. */
  raises: AdBudgetRaiseView[];
  /** The VAT and the total charged; null until it is paid. */
  vatCents: number | null;
  totalCents: number | null;
  paidAt: string | null;
  /**
   * OPEN while the bank disputes it: meanwhile nothing of it is given back.
   * LOST when the bank took money back.
   */
  dispute: 'OPEN' | 'LOST' | null;
  /** Null while nothing of it is given back. */
  refund: AdRefundView | null;
  createdAt: string;
}

/** A campaign in the list of its Profile. */
export interface AdCampaignSummary {
  id: string;
  name: string;
  objective: AdObjective;
  status: AdCampaignStatus;
  /** What all its ad sets cost, before VAT. */
  costCents: number;
  /** What it lacks to be ready; always empty once it is no longer a draft. */
  problems: AdCampaignProblem[];
  /**
   * Whether a payment is open: meanwhile a draft cannot be changed. In a paid
   * campaign, it is one that makes its budget larger.
   */
  beingPaid: boolean;
  /** Whether the bank disputes a payment of it, which stops it. */
  disputed: boolean;
  adSetCount: number;
  adCount: number;
  createdAt: string;
  updatedAt: string;
}

/** A campaign with everything in it. */
export interface AdCampaignView extends AdCampaignSummary {
  adSets: AdSetView[];
  /** Newest first. */
  payments: AdPaymentView[];
}

/** An ad as staff review it. */
export interface AdReviewItem {
  id: string;
  name: string;
  review: AdReviewView;
  /**
   * When what is reviewed was last sent or changed (ISO 8601). The decision
   * names it, and is refused when the ad has changed since.
   */
  submittedAt: string;
  post: {
    id: string;
    type: string;
    caption: string | null;
    media: Array<{
      id: string;
      url: string;
      type: string;
      /** The cover of a video, as it is shown now. */
      thumbnailUrl: string | null;
    }>;
  } | null;
  destinationUrl: string | null;
  payerName: string | null;
  political: boolean;
  adSet: {
    startsOn: string;
    endsOn: string;
    countries: string[];
    languages: AdLanguage[];
    topics: string[];
    placements: AdPlacement[];
  };
  campaign: {
    id: string;
    name: string;
    objective: AdObjective;
    status: AdCampaignStatus;
  };
  advertiser: {
    profileId: string;
    username: string;
    /** The legal name of its verified company. */
    companyName: string | null;
    /** Whether its owner has no access to advertising now. */
    accessWithdrawn: boolean;
  };
  /**
   * The payments to look at: where the company said it is, and the VAT charged.
   * All those whose address has to be checked, or else only the last.
   */
  payments: Array<{
    country: string;
    postalCode: string | null;
    vatCents: number;
    totalCents: number;
  }>;
  /**
   * Whether approving it asks staff to say that they checked the company's
   * address: a Spanish company was charged no VAT.
   */
  addressToCheck: boolean;
  /** What keeps it from being approved now; empty when nothing does. */
  blockers: AdApprovalBlocker[];
}

/** What PATCH /admin/creatives/:id is given. */
export interface DecideAdInput {
  decision: Exclude<AdReviewStatus, 'PENDING'>;
  /** The submittedAt of what was looked at. */
  submittedAt: string;
  /** Asked for to reject. */
  rule?: CampaignAdRejectionRule;
  reason?: string;
  /** Asked for to approve one with addressToCheck. */
  addressChecked?: boolean;
}

/** What GET /campaigns answers. */
export interface AdCampaignPage {
  data: AdCampaignSummary[];
  /** The cursor of the next page; absent on the last one. */
  nextCursor?: string;
}
