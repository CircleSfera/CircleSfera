import { withdrawalDeadline } from '../common/consumer/withdrawal-consent.js';

// How long a withdrawal's claim holds: one older was left by a request that
// stopped half-way, and no longer holds back the end of the add-on in a
// plan (whose refund counts any refund that request made).
export const WITHDRAWAL_CLAIM_MS = 10 * 60 * 1000;

// A row no request to withdraw from its plan holds: never claimed, or too long
// ago.
export function noWithdrawalHolds(now: Date) {
  return {
    OR: [
      { withdrawalClaimedAt: null },
      {
        withdrawalClaimedAt: {
          lt: new Date(now.getTime() - WITHDRAWAL_CLAIM_MS),
        },
      },
    ],
  };
}

// Whether a plan bought at `startedAt` can still be withdrawn from at
// `now`: the last moment of the 14 days included. Used for what the
// person is shown and for what the server allows.
export function withdrawalOpen(startedAt: Date, now: number): boolean {
  return now <= withdrawalDeadline(startedAt).getTime();
}
