// The way back for whoever lost the authenticator app and the recovery codes
// of a sign-in: staff start it, the person confirms it, and after a wait the
// second step goes off.

// What staff checked in the messages of the person. Never an identity
// document.
export const SECOND_STEP_RESET_CHECKS = [
  'DATE_OF_BIRTH',
  'ACCOUNT_CREATED',
  'RECENT_ACTIVITY',
  'LAST_PAYMENT',
] as const;
export type SecondStepResetCheck = (typeof SECOND_STEP_RESET_CHECKS)[number];

// How many of them, at least, to start it.
export const SECOND_STEP_RESET_MIN_CHECKS = 2;

// What only the person knows, not whoever looks at their Profile: one of them
// is always among those checked.
export const SECOND_STEP_RESET_PRIVATE_CHECKS: readonly SecondStepResetCheck[] =
  ['DATE_OF_BIRTH', 'LAST_PAYMENT'];

// Whether what was checked is enough to start it.
export function isEnoughForSecondStepReset(
  checks: readonly SecondStepResetCheck[],
): boolean {
  return (
    new Set(checks).size >= SECOND_STEP_RESET_MIN_CHECKS &&
    checks.some((check) => SECOND_STEP_RESET_PRIVATE_CHECKS.includes(check))
  );
}

// How long it has to wait after the password was reset by email. Until then
// the password says no more than the mailbox does.
export const SECOND_STEP_RESET_AFTER_PASSWORD_DAYS = 7;

// How long the person has to confirm it from their email.
export const SECOND_STEP_RESET_CONFIRM_HOURS = 24;

// How long it then waits, for whoever did not ask for it to stop it.
export const SECOND_STEP_RESET_WAIT_HOURS = 72;
