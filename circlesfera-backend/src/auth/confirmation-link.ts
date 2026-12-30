import crypto from 'node:crypto';

/** How long the link that confirms an email works; its email says it too. */
export const CONFIRMATION_LINK_DAYS = 7;

/** What a sign-in keeps of a new link: what it is found by and when it ends. */
export function newConfirmationLink() {
  return {
    verificationToken: crypto.randomBytes(32).toString('hex'),
    verificationTokenExpires: new Date(
      Date.now() + CONFIRMATION_LINK_DAYS * 24 * 60 * 60 * 1000,
    ),
  };
}
