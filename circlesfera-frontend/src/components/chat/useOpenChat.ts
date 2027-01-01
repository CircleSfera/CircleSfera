import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { chatApi } from '../../services/index';
import { useSocketStore } from '../../stores/socketStore';
import type { Conversation, Message, Participant } from '../../types';
import { logger } from '../../utils/logger';
import { countAgain, queryKeys } from '../../utils/queryKeys';
import { isLeftBehind, useTabLeftBehind } from '../../utils/sharedSession';
import { isStillIn, withGroupChange } from './conversationCache';
import { isNotice } from './groupAdmins';
import {
  catchUpMessages,
  mergeServerMessagesWithOptimistic,
  upsertSentMessage,
  withEdit,
} from './mergeChatMessages';

// The server's page of messages: a full one means there may be more before.
const MESSAGE_PAGE = 50;

/** A deleted message, with nothing left of what it said or carried. */
const asDeleted = (message: Message): Message => ({
  ...message,
  isDeleted: true,
  content: '',
  url: undefined,
  standardUrl: undefined,
  thumbnailUrl: undefined,
  mediaType: undefined,
  voiceUrl: undefined,
  gif: undefined,
  post: undefined,
});

/**
 * An open chat: its messages, a page at a time, and who is in it, kept up to
 * date with what the server tells. It says the chat was read while it is on
 * screen, except for a request nobody accepted yet.
 */
export function useOpenChat(id: string | undefined, viewerId: string) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { socket, markRead } = useSocketStore();
  const [messages, setMessages] = useState<Message[]>([]);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // Older messages are read as the person scrolls up to the top.
  const [hasOlder, setHasOlder] = useState(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  // How many were added at the top by the last read further back, so the
  // view stays on the message the person was looking at.
  const prependedRef = useRef(0);
  // A read further back in flight: a second scroll does not ask the same
  // page again, and its answer is dropped if the messages were read anew
  // meanwhile, as it may not follow from them.
  const loadingOlderRef = useRef(false);
  const olderReadRef = useRef(0);

  const isPendingRequest =
    conversation?.participants?.find((p) => p.profileId === viewerId)
      ?.hasAccepted === false;
  const isPendingRequestRef = useRef(false);
  isPendingRequestRef.current = isPendingRequest;

  const persistRead = useCallback(
    (conversationId: string) => {
      chatApi
        .markAsRead(conversationId)
        .then(() => {
          void countAgain(queryClient, queryKeys.unreadMessages());
        })
        .catch((err) => {
          logger.error('Failed to mark conversation as read', err);
        });
    },
    [queryClient],
  );

  /** Tells the server, and the other person, that the chat was read. */
  const sayRead = useCallback(
    (conv: Conversation) => {
      if (!conv.id) return;
      persistRead(conv.id);
      if (conv.isGroup) return;
      const other = conv.participants?.find(
        (p: Participant) => p.profileId !== viewerId,
      );
      if (other) markRead(conv.id, other.profileId);
    },
    [viewerId, markRead, persistRead],
  );

  useEffect(() => {
    if (!id || !viewerId) return;
    let cancelled = false;
    setMessages([]);
    setConversation(null);
    setIsLoading(true);
    setHasOlder(false);
    prependedRef.current = 0;
    olderReadRef.current += 1;
    loadingOlderRef.current = false;
    setIsLoadingOlder(false);

    chatApi
      .getMessages(id)
      .then((res) => {
        if (cancelled) return;
        setHasOlder(res.data.length >= MESSAGE_PAGE);
        setMessages((prev) =>
          mergeServerMessagesWithOptimistic(res.data, prev),
        );
      })
      .catch((err) => logger.error('Failed to load messages', err))
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    chatApi
      .getConversation(id)
      .then((res) => {
        const conv = res.data;
        if (cancelled || !conv) return;
        setConversation(conv);
        const me = conv.participants?.find(
          (p: Participant) => p.profileId === viewerId,
        );
        if (me?.hasAccepted !== false) sayRead(conv);
      })
      .catch((err) => {
        logger.error('Failed to load conversation', err);
      });

    return () => {
      cancelled = true;
      // A read further back of the chat left behind no longer counts.
      olderReadRef.current += 1;
    };
  }, [id, viewerId, sayRead]);

  // Back from being left behind by another tab: what came meanwhile is read
  // now, and the rest of the chat stays as it was.
  const isLeft = useTabLeftBehind((state) => state.now !== null);
  const wasLeft = useRef(false);
  const shown = useRef({ conversation, messages });
  shown.current = { conversation, messages };
  useEffect(() => {
    if (isLeft) {
      wasLeft.current = true;
      return;
    }
    if (!wasLeft.current || !id) return;
    wasLeft.current = false;
    let cancelled = false;
    chatApi
      .getMessages(id)
      .then((res) => {
        if (cancelled) return;
        olderReadRef.current += 1;
        loadingOlderRef.current = false;
        setIsLoadingOlder(false);
        const { conversation: conv, messages: before } = shown.current;
        if (!catchUpMessages(res.data, before).keptOlder) {
          setHasOlder(res.data.length >= MESSAGE_PAGE);
        }
        setMessages((prev) => catchUpMessages(res.data, prev).messages);
        if (conv && !isPendingRequestRef.current) sayRead(conv);
      })
      .catch((err) => logger.error('Failed to load messages', err));
    return () => {
      cancelled = true;
    };
  }, [isLeft, id, sayRead]);

  useEffect(() => {
    if (!socket || !id) return;

    const handleReceiveMessage = (msg: Message) => {
      if (msg.conversationId !== id) return;
      setMessages((prev) => upsertSentMessage(prev, msg));
      if (isNotice(msg)) {
        // The member it names is admin from now on.
        setConversation(
          (prev) =>
            prev && {
              ...prev,
              participants: prev.participants.map((p: Participant) =>
                p.profileId === msg.senderId ? { ...p, isAdmin: true } : p,
              ),
            },
        );
        return;
      }
      // Nobody reads it in a tab left behind by another one.
      if (isPendingRequestRef.current || isLeftBehind()) return;
      persistRead(id);
      if (msg.senderId !== viewerId) markRead(id, msg.senderId);
    };

    const handleReaction = (data: {
      messageId: string;
      profileId: string;
      reaction: string;
    }) => {
      setMessages((prev) =>
        prev.map((msg) => {
          if (msg.id !== data.messageId) return msg;
          const reactions = [...(msg.reactions ?? [])];
          const at = reactions.findIndex(
            (r) => (r.profileId ?? r.userId) === data.profileId,
          );
          if (at === -1) {
            reactions.push({
              id: Date.now().toString(),
              reaction: data.reaction,
              profileId: data.profileId,
            });
          } else {
            reactions[at] = { ...reactions[at], reaction: data.reaction };
          }
          return { ...msg, reactions };
        }),
      );
    };

    const handleMessagesRead = (data: {
      conversationId: string;
      profileId: string;
      readAt: string;
    }) => {
      if (data.conversationId !== id) return;
      setConversation(
        (prev) =>
          prev && {
            ...prev,
            participants: prev.participants.map((p: Participant) =>
              p.profileId === data.profileId
                ? { ...p, lastReadAt: data.readAt }
                : p,
            ),
          },
      );
    };

    const handleMessageEdited = (edited: Message) => {
      if (edited.conversationId !== id) return;
      setMessages((prev) =>
        prev.map((m) => (m.id === edited.id ? withEdit(m, edited) : m)),
      );
    };

    const handleMessageDeleted = (data: { messageId: string }) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === data.messageId ? asDeleted(m) : m)),
      );
    };

    // The group changed its name, photo, members or admins. Whoever was taken
    // out of it cannot write in it any more: the chat closes and says why.
    const handleGroupChange = (changed: Conversation) => {
      if (changed.id !== id) return;
      if (viewerId && !isStillIn(changed, viewerId)) {
        toast(t('chat.no_longer_in_group'));
        navigate('/direct/inbox');
        return;
      }
      setConversation((prev) => (prev ? withGroupChange(prev, changed) : prev));
    };

    socket.on('receiveMessage', handleReceiveMessage);
    socket.on('conversation_updated', handleGroupChange);
    socket.on('message_reaction', handleReaction);
    socket.on('messages_read', handleMessagesRead);
    socket.on('message_edited', handleMessageEdited);
    socket.on('message_deleted', handleMessageDeleted);

    return () => {
      socket.off('receiveMessage', handleReceiveMessage);
      socket.off('conversation_updated', handleGroupChange);
      socket.off('message_reaction', handleReaction);
      socket.off('messages_read', handleMessagesRead);
      socket.off('message_edited', handleMessageEdited);
      socket.off('message_deleted', handleMessageDeleted);
    };
  }, [socket, id, markRead, persistRead, viewerId, navigate, t]);

  // Reads the messages sent before the oldest one shown and puts them on
  // top. Stops when a read brings less than a full page.
  const loadOlder = useCallback(async () => {
    if (!id || !hasOlder || loadingOlderRef.current) return;
    const oldest = messages.find((m) => !m.tempId && m.id && m.createdAt);
    if (!oldest?.id) return;
    loadingOlderRef.current = true;
    const read = olderReadRef.current;
    setIsLoadingOlder(true);
    try {
      const res = await chatApi.getMessages(id, {
        createdAt: new Date(oldest.createdAt).toISOString(),
        id: oldest.id,
      });
      if (read !== olderReadRef.current) return;
      setHasOlder(res.data.length >= MESSAGE_PAGE);
      const known = new Set(messages.map((m) => m.id));
      const older = res.data.filter((m) => !known.has(m.id));
      if (older.length === 0) return;
      prependedRef.current = older.length;
      setMessages((prev) => {
        const onScreen = new Set(prev.map((m) => m.id));
        return [...older.filter((m) => !onScreen.has(m.id)), ...prev];
      });
    } catch (err) {
      logger.error('Failed to load older messages', err);
    } finally {
      if (read === olderReadRef.current) {
        loadingOlderRef.current = false;
        setIsLoadingOlder(false);
      }
    }
  }, [id, hasOlder, messages]);

  const deleteMessage = useCallback(
    async (messageId: string) => {
      try {
        await chatApi.deleteMessage(messageId);
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId ? asDeleted(m) : m)),
        );
      } catch (err) {
        logger.error('Failed to delete message', err);
        toast.error(t('chat.delete_message_error'));
      }
    },
    [t],
  );

  /** Reacts to a message; the same reaction again takes it away. */
  const react = (messageId: string, emoji: string) => {
    if (!socket || !id) return;
    socket.emit('send_reaction', {
      messageId,
      conversationId: id,
      reaction: emoji,
    });
    setMessages((prev) =>
      prev.map((msg) => {
        if (msg.id !== messageId) return msg;
        const isMine = (r: { profileId?: string; userId?: string }) =>
          (r.profileId ?? r.userId) === viewerId;
        const reactions = msg.reactions ?? [];
        const others = reactions.filter((r) => !isMine(r));
        return {
          ...msg,
          reactions:
            reactions.find(isMine)?.reaction === emoji
              ? others
              : [
                  ...others,
                  {
                    id: Date.now().toString(),
                    reaction: emoji,
                    profileId: viewerId,
                  },
                ],
        };
      }),
    );
  };

  return {
    messages,
    setMessages,
    conversation,
    setConversation,
    isLoading,
    isLoadingOlder,
    loadOlder,
    prependedRef,
    isPendingRequest,
    deleteMessage,
    react,
  };
}
