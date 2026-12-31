import type { InfiniteData } from '@tanstack/react-query';
import type { ConversationPage } from '../../services/chat.service';
import type { Conversation } from '../../types';

// The conversation caches hold either a whole list (the share sheet) or the
// pages of the list read so far (the inbox and the requests). An update is
// written once, for a plain list, and applied to both: the pages are joined,
// changed and cut again at the same sizes, so the place each page ended,
// and the cursor of the next one, stay where the server put them.
export function updateConversationCache(
  prev: unknown,
  update: (list: Conversation[]) => Conversation[],
): unknown {
  if (Array.isArray(prev)) return update(prev as Conversation[]);
  const data = prev as InfiniteData<ConversationPage> | undefined;
  if (!data?.pages) return prev;
  const before = data.pages.flatMap((p) => p.items);
  const after = update(before);
  if (after === before) return prev;
  let at = 0;
  const pages = data.pages.map((page, i) => {
    const size =
      i === data.pages.length - 1 ? after.length - at : page.items.length;
    const items = after.slice(at, at + size);
    at += size;
    return { ...page, items };
  });
  return { ...data, pages };
}

/**
 * A group as the server tells it after a change, over what the app has of it.
 * The change says who is in it and how it is called; the messages, the
 * viewer's own mute and pin, and up to when each member read stay as they are
 * here, since it does not carry them.
 */
export function withGroupChange(
  shown: Conversation,
  changed: Conversation,
): Conversation {
  const before = new Map(shown.participants.map((p) => [p.profileId, p]));
  return {
    ...shown,
    ...changed,
    messages: shown.messages,
    mutedUntil: shown.mutedUntil,
    pinnedAt: shown.pinnedAt,
    participants: changed.participants.map((p) => ({
      ...p,
      lastReadAt: before.get(p.profileId)?.lastReadAt ?? p.lastReadAt,
    })),
  };
}

/** Whether the person is still in the conversation. */
export function isStillIn(
  conversation: Pick<Conversation, 'participants'>,
  profileId: string,
): boolean {
  return conversation.participants.some(
    (p) => p.profileId === profileId && !p.deletedAt,
  );
}
