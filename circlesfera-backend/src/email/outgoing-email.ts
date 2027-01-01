// An address as the logs may show it: the first letter and the domain.
export function maskEmail(address: string): string {
  const at = address.indexOf('@');
  if (at < 1) return '***';
  return `${address[0]}***${address.slice(at)}`;
}

export interface SendMailOptions {
  to: string;
  subject: string;
  html: string;
  // Where an answer to this email goes, when it can be answered.
  replyTo?: string;
  // Extra message headers (the unsubscribe headers of a newsletter).
  headers?: Record<string, string>;
  // An answer staff wrote by hand to someone reached only by email, the
  // notice that a password was changed, or that of the opening to someone of
  // the Waitlist: never held back by the
  // per-recipient ceiling, which receipts, reminders and reset requests
  // anyone can trigger may have filled. Not sent on to the provider.
  outsideRecipientQuota?: boolean;
  // Something waits until this one leaves: with no sends left it is tried
  // again sooner than the others, to be of the first when there are some. Not
  // sent on to the provider.
  goesFirst?: boolean;
  // Something is done only to whoever got this one: where emails cannot leave
  // it fails, instead of being skipped as if it had gone. Not sent on either.
  mustLeave?: boolean;
  // The newsletter this is a copy of, and whose copy: looked at again when it
  // leaves, which may be long after it was queued. Not sent on either.
  newsletter?: NewsletterCopy;
}

export interface NewsletterCopy {
  newsletterId: string;
  userId: string;
}
