import { useVirtualizer } from '@tanstack/react-virtual';
import { motion } from 'framer-motion';
import { type RefObject, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useSocketStore } from '../../stores/socketStore';
import type { Conversation, Message, Participant } from '../../types';
import { EmptyState } from '../ErrorEmptyStates';
import { LoadingSpinner } from '../LoadingStates';
import { isNotice } from './groupAdmins';
import MessageBubble from './MessageBubble';
import { isUnavailable } from './unavailable';

/** Who is writing now: by name in a group, as moving dots in a chat of two. */
function TypingNotice({
  conversation,
  viewerId,
}: {
  conversation: Conversation;
  viewerId: string;
}) {
  const { t } = useTranslation();
  const typingUsers = useSocketStore().typingUsers;
  const typing = (typingUsers[conversation.id] ?? []).filter(
    (profileId) => profileId !== viewerId,
  );
  if (typing.length === 0) return null;

  const inGroup = () =>
    typing.length === 1
      ? t('chat.is_typing', {
          username: conversation.participants.find(
            (p: Participant) => p.profileId === typing[0],
          )?.profile.username,
        })
      : t('chat.people_typing', { count: typing.length });

  return (
    <div className="flex justify-start my-2 ml-2">
      <div className="bg-white/5 border border-white/10 rounded-lg px-2 py-1 rounded-bl-sm">
        {conversation.isGroup ? (
          inGroup()
        ) : (
          <div className="flex items-center gap-1 opacity-80 mt-0.5">
            <span className="text-xs text-brand-primary-text font-bold tracking-wider">
              {t('chat.typing')}
            </span>
            <div className="flex items-center gap-0.5 pt-1">
              {[0, 0.2, 0.4].map((delay) => (
                <motion.div
                  key={delay}
                  animate={{ y: [0, -3, 0] }}
                  transition={{ repeat: Infinity, duration: 0.6, delay }}
                  className="w-1 h-1 bg-brand-primary rounded-full"
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** A notice from the app, in the reader's language: who is now admin. */
function AdminNotice({
  notice,
  conversation,
  viewerId,
}: {
  notice: Message;
  conversation: Conversation | null;
  viewerId: string;
}) {
  const { t } = useTranslation();
  const text = () => {
    if (notice.senderId === viewerId) return t('chat.notice.you_admin');
    const member = conversation?.participants.find(
      (p: Participant) => p.profileId === notice.senderId,
    );
    // Someone in a block with the viewer is named unavailable, as
    // everywhere in the conversation.
    const name =
      isUnavailable(member?.profile) || isUnavailable(notice.sender)
        ? t('chat.unavailable_user')
        : member?.profile?.fullName ||
          member?.profile?.username ||
          notice.sender?.username ||
          t('chat.notice.someone');
    return t('chat.notice.admin_granted', { name });
  };
  return (
    <p className="mx-auto my-2 max-w-[85%] text-center text-xs text-white/60">
      {text()}
    </p>
  );
}

/**
 * The messages of a chat, only those near the screen drawn. It opens on the
 * latest one, follows those that arrive, and stays where the person was when
 * older ones are added at the top.
 */
export default function MessageList({
  messages,
  conversation,
  viewerId,
  isLoading,
  isLoadingOlder,
  isUploading,
  prependedRef,
  onReachTop,
  onReply,
  onReact,
  onEdit,
  onDelete,
  onForward,
}: {
  messages: Message[];
  conversation: Conversation | null;
  viewerId: string;
  isLoading: boolean;
  isLoadingOlder: boolean;
  isUploading: boolean;
  /** How many were just added at the top; read once and set back to 0. */
  prependedRef: RefObject<number>;
  onReachTop: () => void;
  onReply: (message: Message) => void;
  onReact: (messageId: string, emoji: string) => void;
  onEdit: (message: Message, text: string) => void;
  onDelete: (messageId: string) => void;
  onForward: (message: Message) => void;
}) {
  const { t } = useTranslation();
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const lastMessageCountRef = useRef(0);
  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 80,
    overscan: 10,
  });

  useEffect(() => {
    if (messages.length === 0) {
      lastMessageCountRef.current = 0;
      return;
    }

    // Older messages added at the top keep the view where it was.
    if (prependedRef.current > 0) {
      const added = prependedRef.current;
      prependedRef.current = 0;
      lastMessageCountRef.current = messages.length;
      requestAnimationFrame(() => {
        virtualizer.scrollToIndex(added, { align: 'start' });
      });
      return;
    }

    const isNewMessage = messages.length > lastMessageCountRef.current;
    lastMessageCountRef.current = messages.length;

    requestAnimationFrame(() => {
      virtualizer.scrollToIndex(messages.length - 1, {
        align: 'end',
        behavior: isNewMessage ? 'smooth' : 'auto',
      });
    });
  }, [messages.length, virtualizer, prependedRef]);

  // The line that says something is being uploaded goes under the last one.
  useEffect(() => {
    const list = scrollContainerRef.current;
    if (!isUploading || messages.length === 0 || !list) return;
    list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
  }, [isUploading, messages.length]);

  const othersReadUpTo = Math.max(
    0,
    ...(conversation?.participants ?? [])
      .filter((p: Participant) => p.profileId !== viewerId)
      .map((p: Participant) => new Date(p.lastReadAt || 0).getTime()),
  );

  const line = (msg: Message, before: Message | undefined) => {
    if (isNotice(msg)) {
      return (
        <AdminNotice
          notice={msg}
          conversation={conversation}
          viewerId={viewerId}
        />
      );
    }
    const isMe = msg.senderId === viewerId;
    const isSeq =
      !!before && !isNotice(before) && before.senderId === msg.senderId;
    return (
      <MessageBubble
        msg={msg}
        isMe={isMe}
        isSeq={isSeq}
        showAvatar={!isMe && !isSeq}
        onReply={onReply}
        onReact={onReact}
        onEdit={onEdit}
        onDelete={onDelete}
        onForward={onForward}
        isRead={new Date(msg.createdAt).getTime() <= othersReadUpTo}
        currentUserId={viewerId}
      />
    );
  };

  return (
    <div
      ref={scrollContainerRef}
      onScroll={(e) => {
        if (e.currentTarget.scrollTop < 200) onReachTop();
      }}
      className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-6 py-4 space-y-4 custom-scrollbar relative z-0"
    >
      {isLoadingOlder && (
        <div className="flex justify-center py-2">
          <LoadingSpinner size="sm" />
        </div>
      )}
      {isLoading && (
        <div className="flex flex-col items-center justify-center h-full gap-3">
          <LoadingSpinner size="md" />
          <span className="text-sm font-medium text-white/60">
            {t('chat.loading_history')}
          </span>
        </div>
      )}

      {!isLoading && messages.length === 0 && !isUploading && (
        <EmptyState
          icon="comments"
          title={t('chat.no_messages')}
          message={t('chat.say_hello')}
        />
      )}

      {messages.length > 0 && (
        <div
          className="relative w-full"
          style={{ height: `${virtualizer.getTotalSize()}px` }}
        >
          {virtualizer.getVirtualItems().map(({ index, start }) => {
            const msg = messages[index];
            return (
              msg && (
                <div
                  key={msg.id || msg.tempId}
                  ref={virtualizer.measureElement}
                  data-index={index}
                  className="absolute left-0 top-0 w-full px-0"
                  style={{ transform: `translateY(${start}px)` }}
                >
                  {line(msg, messages[index - 1])}
                </div>
              )
            );
          })}
        </div>
      )}

      {conversation && (
        <TypingNotice conversation={conversation} viewerId={viewerId} />
      )}
      <div className="h-2 shrink-0" />

      {isUploading && (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex justify-end p-2"
        >
          <div className="bg-white/10 backdrop-blur-md rounded-lg px-4 py-2 text-xs text-white/60 animate-pulse border border-white/5">
            {t('chat.uploading_attachment')}
          </div>
        </motion.div>
      )}
    </div>
  );
}
