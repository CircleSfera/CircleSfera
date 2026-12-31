// The way back for whoever lost the authenticator app and the recovery codes
// of a sign-in: staff start it, the person confirms it, and after a wait the
// second step goes off.

// What staff compare themselves with what the person says: one at least.
// Never an identity document.
export const SECOND_STEP_RESET_STAFF_CHECKS = [
  'ACCOUNT_CREATED',
  'RECENT_ACTIVITY',
  'LAST_PAYMENT',
] as const;
export type SecondStepResetStaffCheck =
  (typeof SECOND_STEP_RESET_STAFF_CHECKS)[number];

// All that is kept as checked. The date of birth always is, the one fact that
// neither the Profile nor the emails we send say: staff type the one the
// person gave, the server compares it, and nobody is shown the real one.
export type SecondStepResetCheck = 'DATE_OF_BIRTH' | SecondStepResetStaffCheck;

// How many dates of birth that are not the one of an account are taken in
// these hours, whoever on staff types them. After them no other is compared.
export const SECOND_STEP_RESET_DATE_TRIES = 3;
export const SECOND_STEP_RESET_DATE_TRIES_HOURS = 24;

// How long it has to wait after the password was reset by email. Until then
// the password says no more than the mailbox does.
export const SECOND_STEP_RESET_AFTER_PASSWORD_DAYS = 7;

// How long an objection to removing the passkeys counts: until then only
// another member of staff may ask for it again.
export const SECOND_STEP_RESET_OBJECTION_DAYS = 90;

// How long the person has to confirm it from their email.
export const SECOND_STEP_RESET_CONFIRM_HOURS = 24;

// How long it then waits, for whoever did not ask for it to stop it.
export const SECOND_STEP_RESET_WAIT_HOURS = 72;
