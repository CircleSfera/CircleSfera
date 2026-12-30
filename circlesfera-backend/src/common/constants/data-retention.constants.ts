// Retention of personal data that has no product use after a while.
export const PLAINTEXT_IP_RETENTION_DAYS = 90;
// Warning and strike records are deleted this long after they expire,
// unless they still cause a ban or suspension in force.
export const STRIKE_RECORD_RETENTION_DAYS_AFTER_EXPIRY = 365;
// Read in-app notifications.
export const READ_NOTIFICATION_RETENTION_DAYS = 90;
// Closed support tickets, resolved appeals, ended resets of a second step and
// the staff audit log.
export const CASE_RECORD_RETENTION_DAYS = 730;
// Failed data export requests (completed ones expire with their file).
export const FAILED_EXPORT_RETENTION_DAYS = 7;
// Payments of advertising campaigns that were never paid.
export const UNPAID_AD_PAYMENT_RETENTION_DAYS = 30;
// What a post left to do, once it is done.
export const SENT_POST_TASK_RETENTION_DAYS = 7;
// The email that says how a second step reset ended, once it left the outbox.
export const SENT_EMAIL_TASK_RETENTION_DAYS = 7;
// Paid promotions whose owner erased the account, once settled: a refund can
// still fail during this time, and then it is owed again.
export const SETTLED_PROMOTION_RETENTION_DAYS = 90;
// Company verification, as the Privacy Policy says: a draft, with its
// documents, 30 days after it last changed; a rejected or withdrawn
// application 12 months after its decision or withdrawal (its documents went
// then); an approved one, with its documents, 12 months after it ends.
export const COMPANY_VERIFICATION_DRAFT_RETENTION_DAYS = 30;
export const COMPANY_VERIFICATION_CLOSED_RETENTION_MONTHS = 12;

// An email left on the Waitlist, counted from when it was left. It goes
// earlier when its person confirms the email of their account.
export const WAITLIST_RETENTION_MONTHS = 12;

// How a task of the server's cron ended, while it still works. It holds no
// person's data.
export const SERVER_TASK_RUN_RETENTION_DAYS = 90;
