import type { Message } from '../../types';

// Keep optimistic/temp messages that the server list has not caught up with
// Yet, so an in-flight history fetch cannot wipe a just-sent bubble.
export function mergeServerMessagesWithOptimistic(
  serverMessages: Message[],
  localMessages: Message[],
): Message[] {
  const last = serverMessages.at(-1);
  const pending = localMessages.filter((local) => {
    // A message the server already gave an id to is matched by that id
    // only: two GIFs from one sender both have empty text. It is kept when it
    // came after the list was read, not when it is from before it.
    if (local.id && local.id !== local.tempId) {
      return (
        !serverMessages.some((server) => server.id === local.id) &&
        (!last || new Date(local.createdAt) >= new Date(last.createdAt))
      );
    }
    if (!local.tempId) return false;
    return !serverMessages.some(
      (server) =>
        server.id === local.id ||
        (server.senderId === local.senderId &&
          server.content === local.content &&
          server.gif?.id === local.gif?.id),
    );
  });
  return pending.length > 0 ? [...serverMessages, ...pending] : serverMessages;
}

/**
 * The latest messages, read again, joined to those shown. The older ones the
 * person had scrolled up to stay, unless so many came that the two do not
 * meet: there would be a gap between them.
 */
export function catchUpMessages(latest: Message[], shown: Message[]) {
  const from = shown.findIndex((message) => message.id === latest[0]?.id);
  const older = from > 0 ? shown.slice(0, from) : [];
  return {
    messages: [
      ...older,
      ...mergeServerMessagesWithOptimistic(latest, shown.slice(older.length)),
    ],
    keptOlder: older.length > 0,
  };
}

/**
 * A message after an edit. What tells of the edit carries the message alone:
 * its reactions, the message it answers and what it shares stay as shown.
 */
export function withEdit(shown: Message, edited: Message): Message {
  return { ...shown, ...edited };
}

export function upsertSentMessage(prev: Message[], sent: Message): Message[] {
  if (sent.tempId) {
    const byTemp = prev.findIndex((m) => m.tempId === sent.tempId);
    if (byTemp !== -1) {
      const next = [...prev];
      next[byTemp] = sent;
      return next;
    }
  }
  if (sent.id && prev.some((m) => m.id === sent.id)) return prev;
  return [...prev, sent];
}
