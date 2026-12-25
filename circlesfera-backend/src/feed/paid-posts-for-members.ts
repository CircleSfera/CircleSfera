import type { CurrentUserData } from '../auth/decorators/current-user.decorator.js';

/**
 * Whether a list may bring what is paid for. A team member browses as the
 * Business Profile they work on, so a list is built for that Profile and its
 * owner's date of birth. The member's own age is not the owner's: they are
 * given nothing that is paid for.
 */
export const isShownPaid = (user: CurrentUserData): boolean => !user.memberRole;
