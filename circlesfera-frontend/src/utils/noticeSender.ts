import type { Notification } from '../types';

type Sender = Pick<Notification, 'sender' | 'targetType'>;
type Translate = (key: string) => string;

/** A notice from the support team, not from a person. */
export const isSupportNotice = (notif: { targetType?: string | null }) =>
  notif.targetType === 'support_ticket';

/**
 * A notice with no sender comes from CircleSfera itself: a moderation
 * decision, a report's outcome, help. No member of staff is ever named.
 */
export const isFromCircleSfera = (notif: Sender) =>
  !notif.sender && !isSupportNotice(notif);

/** Who a notice is from, as its row names it. */
export const senderName = (notif: Sender, t: Translate): string => {
  if (isSupportNotice(notif)) return t('notifications.from_support');
  if (isFromCircleSfera(notif)) return t('notifications.from_circlesfera');
  return notif.sender?.username || t('notifications.unknown_user');
};

/**
 * A notice that has just arrived, in one line. Its text comes from the server
 * in the reader's language: what a person did goes on from their name, and
 * what CircleSfera says is a sentence of its own.
 */
export const noticeLine = (
  notif: Sender & Pick<Notification, 'content'>,
  t: Translate,
): string => {
  const fromPerson = !!notif.sender && !isSupportNotice(notif);
  const name = (fromPerson && notif.sender?.fullName) || senderName(notif, t);
  if (!notif.content) return name;
  return `${name}${fromPerson ? '' : ':'} ${notif.content}`;
};
