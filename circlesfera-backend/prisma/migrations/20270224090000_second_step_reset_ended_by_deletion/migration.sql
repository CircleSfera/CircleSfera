-- Asking to delete the account stops a reset of the second step, and staff read
-- that and not that it was stopped from the settings. A new value only:
-- additive. Once a reset holds it, the image before this one cannot read that
-- reset: for that account, the staff list of its sign-ins and the export of its
-- data fail. Those stopped this way before keep what they say: nothing tells them
-- from the ones stopped from the settings.
ALTER TYPE "SecondStepResetEnd" ADD VALUE 'ACCOUNT_DELETION';
