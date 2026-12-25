// The refunds the product could not make on its own: staff give the money back
// some other way and write down how.

// What the payment was for.
export const HAND_REFUND_KINDS = ['PROMOTION', 'AD_CAMPAIGN'] as const;
export type HandRefundKind = (typeof HAND_REFUND_KINDS)[number];

// - BANK_TRANSFER: staff sent the money by bank transfer.
// - NOTHING_OWED: looked at, there was nothing left to give back.
// One refunded from the payment provider's own pages is not written down: the
// provider tells of it.
export const HAND_REFUND_WAYS = ['BANK_TRANSFER', 'NOTHING_OWED'] as const;
export type HandRefundWay = (typeof HAND_REFUND_WAYS)[number];

// Why it was left to staff, told by what they have to do about it.
// - WAITING_BANK: a dispute stopped it: staff answer the dispute, and give
//   nothing back besides.
// - REFUNDED_OUTSIDE: part of what was owed was given back by hand already.
// - DISPUTED_IN_PART: the bank took back only a part.
// - VIEWS_NOT_REAL: views charged turned out to be of automated accounts once
//   the rest had been given back.
// - FAILED: the bank or the provider did not give it back.
export type HandRefundReason =
  | 'WAITING_BANK'
  | 'REFUNDED_OUTSIDE'
  | 'DISPUTED_IN_PART'
  | 'VIEWS_NOT_REAL'
  | 'FAILED';

// The note staff leave when they settle a refund or a lost dispute: the
// reference of the transfer, or what was checked. Kept in the audit log.
export const STAFF_NOTE_MIN_LENGTH = 10;
export const STAFF_NOTE_MAX_LENGTH = 500;
