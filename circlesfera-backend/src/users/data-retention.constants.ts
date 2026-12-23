/**
 * Financial and legal data retention policy for CircleSfera.
 *
 * Each record class is assigned a retention window and a disposal method.
 * This file is the single authoritative reference for lifecycle decisions
 * made during account deletion, maintenance jobs, and audit tooling.
 *
 * Retention classes:
 *  - FINANCIAL_AUDIT  : Records required for fiscal/legal compliance (≥ 7 years).
 *                       Rows survive user hard-deletion; the userId FK is set to NULL
 *                       (onDelete: SetNull). A maintenance job prunes them after the
 *                       retention window expires.
 *  - LEGAL_PROOF      : The least that proves what a person answered, kept without
 *                       the person after their account is erased, only for an
 *                       authority or a judge. A maintenance job prunes it.
 *  - OPERATIONAL      : Records that serve product features only. No retention obligation
 *                       beyond product necessity. Deleted via CASCADE when the owning
 *                       user is hard-deleted, but for the promotions still owed.
 *  - SOCIAL_CONTENT   : User-generated content on Profile. Deleted on hard-deletion;
 *                       platform moderation logs may be retained separately.
 */

import { SETTLED_PROMOTION_RETENTION_DAYS } from '../common/constants/data-retention.constants.js';

export type RetentionClass =
  'FINANCIAL_AUDIT' | 'LEGAL_PROOF' | 'OPERATIONAL' | 'SOCIAL_CONTENT';
export type DisposalMethod =
  'SET_NULL_ON_USER_DELETE' | 'CASCADE_DELETE' | 'ANONYMIZE';

export interface RetentionPolicy {
  /** Human-readable label for the record class. */
  label: string;
  /** Prisma model / database table identifier. */
  model: string;
  /** Retention class governing the lifecycle decision. */
  retentionClass: RetentionClass;
  /** Minimum number of days the record must be retained after creation. */
  retentionDays: number;
  /** How the record is disposed when user account is hard-deleted. */
  disposalMethod: DisposalMethod;
  /** Authoritative reference for the retention requirement. */
  rationale: string;
}

/**
 * Canonical retention policy for every persisted financial/legal record class.
 *
 * IMPORTANT: Any change to this map must be reviewed by the platform operator
 * and reflected in the data-processing addendum (DPA) with payment providers.
 */
export const DATA_RETENTION_POLICY = {
  /**
   * Monetary transactions (plans, promotions and advertising campaigns).
   * onDelete: SetNull — row survives; senderId becomes NULL.
   * Schema already compliant.
   */
  Transaction: {
    label: 'Monetary Transaction',
    model: 'Transaction',
    retentionClass: 'FINANCIAL_AUDIT',
    retentionDays: 7 * 365, // 7 years
    disposalMethod: 'SET_NULL_ON_USER_DELETE',
    rationale:
      'Payment records required for tax authority reporting, VAT reconciliation, and potential dispute evidence.',
  },

  /**
   * Platform subscription records tied to Stripe subscriptions.
   * Changed to onDelete: SetNull (migration 20260916220736).
   */
  PlatformSubscription: {
    label: 'Platform Subscription',
    model: 'PlatformSubscription',
    retentionClass: 'FINANCIAL_AUDIT',
    retentionDays: 7 * 365, // 7 years
    disposalMethod: 'SET_NULL_ON_USER_DELETE',
    rationale:
      'Subscription billing records required for refund processing, chargeback defence, and fiscal audit.',
  },

  /**
   * Promotions of a post. One never paid, or spent whole, goes with the
   * account. One paid with budget left stays without its owner, for what it
   * did not spend to be given back, and the maintenance job deletes it once
   * that has been settled for as long as said here.
   */
  Promotion: {
    label: 'Advertising Promotion',
    model: 'Promotion',
    retentionClass: 'OPERATIONAL',
    retentionDays: SETTLED_PROMOTION_RETENTION_DAYS,
    disposalMethod: 'SET_NULL_ON_USER_DELETE',
    rationale:
      'What was not spent is owed to whoever paid, account or not. The payment itself is kept in the ledger.',
  },

  /**
   * What was paid for an advertising campaign, and the terms accepted to pay
   * it. The row survives its campaign and its payer, without either. One
   * never paid is no sale: once the provider says so it is closed, and the
   * maintenance job deletes it after 30 days.
   */
  AdCampaignPayment: {
    label: 'Advertising Campaign Payment',
    model: 'AdCampaignPayment',
    retentionClass: 'FINANCIAL_AUDIT',
    retentionDays: 7 * 365, // 7 years
    disposalMethod: 'SET_NULL_ON_USER_DELETE',
    rationale:
      'The amounts, the VAT and the terms accepted are the evidence of a sale to a company, for its invoice, a refund or a dispute.',
  },

  /**
   * Campaigns of the Ads Manager, with their ad sets and ads. What was paid
   * for one is kept apart (AdCampaignPayment).
   */
  AdCampaign: {
    label: 'Advertising Campaign',
    model: 'AdCampaign',
    retentionClass: 'OPERATIONAL',
    retentionDays: 0,
    disposalMethod: 'CASCADE_DELETE',
    rationale:
      'What a campaign says belongs to its Profile and is erased with it; the money paid for it is kept in its payments and in the ledger.',
  },

  /**
   * What a deleted account answered about its ads: the option, when and the
   * version of the texts, found only by who has the email it had.
   */
  AdConsentProof: {
    label: 'Proof of Ad Consent',
    model: 'AdConsentProof',
    retentionClass: 'LEGAL_PROOF',
    retentionDays: 3 * 365, // 3 years
    disposalMethod: 'ANONYMIZE',
    rationale:
      'A consent has to be provable while it can still be claimed against. The answers themselves are erased with the account.',
  },

  /**
   * Completed GDPR data export requests.
   * Retained for 7 days (export expiry window), then pruned by maintenance job.
   */
  DataExportRequest: {
    label: 'GDPR Data Export Request',
    model: 'DataExportRequest',
    retentionClass: 'OPERATIONAL',
    retentionDays: 7,
    disposalMethod: 'CASCADE_DELETE',
    rationale:
      'GDPR compliance record. Export file is served for 7 days, then purged by the clean-expired-data-exports cron.',
  },
} as const satisfies Record<string, RetentionPolicy>;

/**
 * Returns all record classes that have a FINANCIAL_AUDIT retention class.
 * Used by account deletion logging and future maintenance pruning jobs.
 */
export function getFinancialAuditRecords(): RetentionPolicy[] {
  return Object.values(DATA_RETENTION_POLICY).filter(
    (p) => p.retentionClass === 'FINANCIAL_AUDIT',
  );
}
