import type { TFunction } from 'i18next';
import type { Conversation, Participant } from '../../types';
import { isUnavailable, personName } from './unavailable';

/** Who a chat is with, as its header, its details and its calls show it. */
export interface ChatHeading {
  name: string;
  isGroup: boolean;
  /** Empty in a group, and for someone in a block with the viewer. */
  username: string;
  avatar?: string | null;
  thumbnailUrl?: string | null;
  standardUrl?: string | null;
  unavailable: boolean;
  /** The other person of a chat of two; null in a group. */
  otherProfileId: string | null;
}

export function chatHeading(
  conversation: Conversation | null,
  viewer: { id: string; username?: string } | null,
  t: TFunction,
): ChatHeading {
  const nobody = {
    username: '',
    avatar: null,
    unavailable: false,
    otherProfileId: null,
  };
  if (!conversation || !viewer) {
    return { ...nobody, name: t('chat.chat'), isGroup: false };
  }
  if (conversation.isGroup) {
    return {
      ...nobody,
      name: conversation.name || t('chat.group_chat'),
      isGroup: true,
    };
  }

  const myUsername = viewer.username?.toLowerCase();
  const other =
    conversation.participants.find(
      (p: Participant) =>
        p.profile?.username?.toLowerCase() !== myUsername &&
        p.profileId !== viewer.id,
    ) ?? conversation.participants[0];
  const person = other?.profile;
  const unavailable = isUnavailable(person);
  return {
    name: personName(person, t),
    isGroup: false,
    username: unavailable ? '' : person?.username || '',
    avatar: unavailable ? null : person?.avatar,
    thumbnailUrl: person?.thumbnailUrl,
    standardUrl: person?.standardUrl,
    unavailable,
    otherProfileId: other?.profileId ?? null,
  };
}
