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
 * with the text: a payment asked for with another version is refused, so the
 * app shows the new text first. A draft until the terms are approved; nothing
 * is sold meanwhile.
 */
export const AD_TERMS_VERSION = 'draft-1';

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
  'POST_NOT_AVAILABLE',
  'POLITICAL_AD',
  'DESTINATION_MISSING',
  'COST_OVER_LIMIT',
] as const;

export type AdCampaignProblem = (typeof AD_CAMPAIGN_PROBLEMS)[number];

/**
 * Why a Profile cannot write campaigns, the first that applies in this order:
 *
 * - NOT_OWNER: the session is not of the Profile's owner.
 * - PROFILE_RESTRICTED: the Profile is banned or suspended.
 * - BUSINESS_PROFILE_REQUIRED: it is not a Business Profile.
 * - COMPANY_NOT_VERIFIED: it does not show the verified company mark now.
 */
export const ADS_ACCESS_REFUSALS = [
  'NOT_OWNER',
  'PROFILE_RESTRICTED',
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
}

/** An ad, as its owner reads it. */
export interface AdView {
  id: string;
  name: string;
  /** The post it shows; null once the post is erased. */
  postId: string | null;
  /** Where it leads, only in a campaign for clicks on a link. */
  destinationUrl: string | null;
  /** Who pays, when it is not the verified company. */
  payerName: string | null;
  political: boolean;
  /** When the political answer was given or last changed (ISO 8601). */
  politicalDeclaredAt: string;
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
  /** What it costs in all, before VAT. */
  costCents: number;
  /** ISO 3166-1 alpha-2 codes; empty for everywhere. */
  countries: string[];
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

/** What it answers: the page of the payment provider to pay on. */
export interface AdCheckout {
  paymentId: string;
  url: string;
}

/** What GET /campaigns/:id/payments/:paymentId/invoice answers. */
export interface AdInvoiceLink {
  url: string;
}

/** A payment of a campaign, as its owner reads it. */
export interface AdPaymentView {
  id: string;
  /** Never CANCELLED: what was not paid is not listed. */
  status: Exclude<AdPaymentStatus, 'CANCELLED'>;
  /** Integer cents of euro, before VAT. */
  budgetCents: number;
  /** The VAT and the total charged; null until it is paid. */
  vatCents: number | null;
  totalCents: number | null;
  paidAt: string | null;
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
  /** Whether a payment is open: meanwhile the draft cannot be changed. */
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

/** What GET /campaigns answers. */
export interface AdCampaignPage {
  data: AdCampaignSummary[];
  /** The cursor of the next page; absent on the last one. */
  nextCursor?: string;
}
