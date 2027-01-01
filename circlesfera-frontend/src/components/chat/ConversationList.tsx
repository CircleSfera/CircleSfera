import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { TFunction } from 'i18next';
import { BellOff, ChevronLeft, Edit, Pin, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { chatApi } from '../../services/chat.service';
import { useAuthStore } from '../../stores/authStore';
import { useNotificationsStore } from '../../stores/notificationsStore';
import { useSocketStore } from '../../stores/socketStore';
import type { Conversation, Message, Participant } from '../../types';
import { getMessagePreviewText } from '../../utils/chatMessageDisplay';
import { queryKeys } from '../../utils/queryKeys';
import { EmptyState } from '../ErrorEmptyStates';
import { LoadingSpinner } from '../LoadingStates';
import UserAvatar from '../UserAvatar';
import {
  isStillIn,
  updateConversationCache,
  withGroupChange,
} from './conversationCache';
import { isNotice } from './groupAdmins';
import NewChatModal from './NewChatModal';
import { isUnavailable, personName } from './unavailable';

// The list is read a page at a time as it scrolls, so every conversation can
// be reached. Requests share their pages with the requests folder.
// Requests with one of the Profile's hidden words wait in a list of their
// own, reached from the requests.
type ChatFolder = 'inbox' | 'requests' | 'hidden_requests';

const folderPages = (folder: ChatFolder) => ({
  queryKey: queryKeys.conversations('pages', folder),
  queryFn: async ({ pageParam }: { pageParam: string | null }) => {
    const res = await chatApi.getConversationPage(folder, pageParam);
    return res.data;
  },
  initialPageParam: null as string | null,
  getNextPageParam: (last: { nextCursor: string | null }) =>
    last.nextCursor ?? undefined,
});

export default function ConversationList() {
  const { id: activeId } = useParams();
  const queryClient = useQueryClient();
  const listRef = useRef<HTMLDivElement>(null);
  const [folder, setFolder] = useState<ChatFolder>('inbox');

  const pages = useInfiniteQuery(folderPages(folder));
  const conversations = pages.data?.pages.flatMap((p) => p.items ?? []) ?? [];
  const loading = pages.isLoading;

  const requestPages = useInfiniteQuery(folderPages('requests'));
  const requestsCount =
    requestPages.data?.pages.reduce((n, p) => n + (p.items?.length ?? 0), 0) ??
    0;
  // More requests than read so far: the count says so.
  const requestsLabel = requestPages.hasNextPage
    ? `${requestsCount}+`
    : `${requestsCount}`;

  const hiddenPages = useInfiniteQuery({
    ...folderPages('hidden_requests'),
    enabled: folder !== 'inbox',
  });
  const hiddenCount =
    hiddenPages.data?.pages.reduce((n, p) => n + (p.items?.length ?? 0), 0) ??
    0;

  // The count of the menu, which follows each message as it comes.
  const unreadCount = useNotificationsStore(
    (state) => state.unreadMessagesCount,
  );
  // Counted again on opening the list, in case one came and its count failed.
  useEffect(() => {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.unreadMessages(),
    });
  }, [queryClient]);

  const [isNewChatOpen, setIsNewChatOpen] = useState(false);
  const me = useAuthStore((state) => state.profile);
  const [searchQuery, setSearchQuery] = useState('');
  const { t, i18n } = useTranslation();

  const { socket, userStatuses } = useSocketStore();

  useEffect(() => {
    if (!socket) return;

    // The list is cached per folder, a page at a time, and the share sheet
    // keeps a list of its own: the updates go to every conversations cache,
    // never mutating it.
    const handleNewMessage = (msg: Message) => {
      // A notice from the app (someone became admin) is shown in the chat
      // only: it is never a conversation's latest message nor unread, as the
      // server's list does not take it either.
      if (isNotice(msg)) return;
      let found = false;
      queryClient.setQueriesData<unknown>(
        { queryKey: queryKeys.conversations() },
        (cached: unknown) =>
          updateConversationCache(cached, (prev) => {
            const idx = prev.findIndex((c) => c.id === msg.conversationId);
            if (idx === -1) return prev;
            found = true;
            const conv = prev[idx];
            const current = (conv.messages as Message[]) || [];
            // A message sent from this device replaces its optimistic copy.
            const tempIdx = msg.tempId
              ? current.findIndex((m) => m.tempId === msg.tempId)
              : -1;
            if (tempIdx === -1 && current.some((m) => m.id === msg.id)) {
              // A repeated event for a message already shown changes nothing.
              return prev;
            }
            // Only a message newer than the latest one moves the conversation
            // to the top; a late event for an older message keeps its place
            // and lands in time order, so the preview stays the latest one.
            const time = (m: Message) => new Date(m.createdAt).getTime();
            const latest = current[0];
            const isNewest =
              tempIdx !== -1 || !latest || time(msg) >= time(latest);
            const messages = [...current];
            if (tempIdx !== -1) {
              messages[tempIdx] = msg;
            } else if (isNewest) {
              messages.unshift(msg);
            } else {
              const at = messages.findIndex((m) => time(m) < time(msg));
              messages.splice(at === -1 ? messages.length : at, 0, msg);
            }
            const updated = { ...conv, messages };
            return isNewest
              ? [updated, ...prev.slice(0, idx), ...prev.slice(idx + 1)]
              : prev.map((c, i) => (i === idx ? updated : c));
          }),
      );
      // A conversation not in any list yet: load it with its participants.
      if (!found) {
        queryClient.invalidateQueries({ queryKey: queryKeys.conversations() });
      }
    };

    const handleConversationDeleted = ({
      conversationId,
    }: {
      conversationId: string;
    }) => {
      queryClient.setQueriesData<unknown>(
        { queryKey: queryKeys.conversations() },
        (cached: unknown) =>
          updateConversationCache(cached, (prev) =>
            prev.some((c) => c.id === conversationId)
              ? prev.filter((c) => c.id !== conversationId)
              : prev,
          ),
      );
    };

    // A group changed its name, photo or members; whoever was taken out of it
    // no longer has it in the list.
    const handleGroupChange = (changed: Conversation) => {
      const isOut = !!me?.id && !isStillIn(changed, me.id);
      queryClient.setQueriesData<unknown>(
        { queryKey: queryKeys.conversations() },
        (cached: unknown) =>
          updateConversationCache(cached, (prev) => {
            if (!prev.some((c) => c.id === changed.id)) return prev;
            return isOut
              ? prev.filter((c) => c.id !== changed.id)
              : prev.map((c) =>
                  c.id === changed.id ? withGroupChange(c, changed) : c,
                );
          }),
      );
    };

    socket.on('receiveMessage', handleNewMessage);
    socket.on('conversation_updated', handleGroupChange);
    socket.on('conversationDeleted', handleConversationDeleted);

    return () => {
      socket.off('receiveMessage', handleNewMessage);
      socket.off('conversation_updated', handleGroupChange);
      socket.off('conversationDeleted', handleConversationDeleted);
    };
  }, [socket, queryClient, me?.id]);

  const filteredConversations = conversations.filter((c) => {
    if (!searchQuery) return true;
    const participants = c.participants || [];
    const otherProfile = participants.find(
      (p: Participant) => p.profileId !== me?.id,
    )?.profile;
    const name =
      c.name || otherProfile?.fullName || otherProfile?.username || '';
    return name.toLowerCase().includes(searchQuery.toLowerCase());
  });

  const virtualizer = useVirtualizer({
    count: filteredConversations.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 72,
    overscan: 8,
  });

  // Near the end of what is read, the next page is read.
  const virtualItems = virtualizer.getVirtualItems();
  const lastIndex = virtualItems.at(-1)?.index ?? -1;
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = pages;
  useEffect(() => {
    if (
      hasNextPage &&
      !isFetchingNextPage &&
      !searchQuery &&
      lastIndex >= filteredConversations.length - 5
    ) {
      void fetchNextPage();
    }
  }, [
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    searchQuery,
    lastIndex,
    filteredConversations.length,
  ]);

  if (loading) {
    return (
      <div className="flex flex-col h-full bg-black/95 border-r border-white/10 items-center justify-center gap-3">
        <LoadingSpinner size="md" />
        <p className="text-sm text-white/60 font-medium">{t('chat.loading')}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-transparent">
      {/* Header Area */}
      <div className="p-2.5 md:p-4 flex flex-col gap-3 md:gap-4 bg-black/80 backdrop-blur-2xl sticky top-0 z-10 border-b border-white/10">
        <div className="flex justify-between items-center">
          <Link
            to="/"
            aria-label={t('common.back')}
            className="w-11 h-11 -ml-2 text-white hover:bg-white/10 rounded-full transition-colors flex items-center justify-center"
          >
            <ChevronLeft size={28} />
          </Link>
          <h2 className="text-lg font-bold text-white tracking-tight flex-1 text-center">
            {me?.username || t('chat.messages')}
          </h2>
          <button
            type="button"
            onClick={() => setIsNewChatOpen(true)}
            aria-label={t('chat.new_message')}
            className="w-11 h-11 -mr-2 text-white hover:bg-white/10 rounded-full transition-colors flex items-center justify-center"
          >
            <Edit size={24} />
          </button>
        </div>

        {/* Search Bar */}
        <div className="relative group">
          <div className="absolute inset-y-0 left-3 flex items-center pointer-events-none">
            <Search
              size={16}
              className="text-white/80 group-focus-within:text-white transition-colors"
            />
          </div>
          <input
            type="text"
            placeholder={t('chat.search')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full h-12 bg-white/10 text-sm text-white rounded-xl pl-9 pr-4 focus:bg-white/20 outline-none placeholder:text-white/50 transition-all font-medium"
          />
        </div>

        {/* Folder Tabs */}
        <div className="flex border-b border-white/10 px-1 gap-6 text-sm font-medium">
          <button
            type="button"
            onClick={() => setFolder('inbox')}
            className={`min-h-11 transition-all relative flex items-center gap-1.5 ${
              folder === 'inbox'
                ? 'text-white font-semibold'
                : 'text-white/60 hover:text-white'
            }`}
          >
            <span>{t('chat.inbox')}</span>
            {unreadCount > 0 && (
              <span className="min-w-5 px-1.5 text-xs font-bold bg-brand-primary text-white rounded-full text-center">
                {unreadCount}
              </span>
            )}
            {folder === 'inbox' && (
              <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-linear-to-r from-brand-secondary to-brand-primary rounded-full shadow-[0_0_8px_rgba(var(--brand-primary-rgb),0.5)]" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setFolder('requests')}
            className={`min-h-11 transition-all relative flex items-center gap-1.5 ${
              folder !== 'inbox'
                ? 'text-white font-semibold'
                : 'text-white/60 hover:text-white'
            }`}
          >
            <span>{t('chat.requests')}</span>
            {requestsCount > 0 && (
              <span className="min-w-5 px-1.5 text-xs font-bold bg-brand-primary text-white rounded-full text-center">
                {requestsLabel}
              </span>
            )}
            {folder !== 'inbox' && (
              <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-linear-to-r from-brand-secondary to-brand-primary rounded-full shadow-[0_0_8px_rgba(var(--brand-primary-rgb),0.5)]" />
            )}
          </button>
        </div>
      </div>

      {isNewChatOpen && (
        <NewChatModal
          isOpen={isNewChatOpen}
          onClose={() => setIsNewChatOpen(false)}
        />
      )}

      <div
        ref={listRef}
        className="flex-1 overflow-y-auto custom-scrollbar p-2 min-h-0"
      >
        {folder === 'hidden_requests' && (
          <div className="px-2 pb-2">
            <button
              type="button"
              onClick={() => setFolder('requests')}
              className="min-h-11 flex items-center gap-1 text-sm font-semibold text-white"
            >
              <ChevronLeft size={18} aria-hidden />
              {t('chat.hidden_requests')}
            </button>
            <p className="text-xs text-white/60">
              {t('chat.hidden_requests_desc')}
            </p>
          </div>
        )}
        {folder === 'requests' && hiddenCount > 0 && (
          <button
            type="button"
            onClick={() => setFolder('hidden_requests')}
            className="mx-2 mb-2 min-h-12 w-[calc(100%-1rem)] flex items-center justify-between rounded-xl bg-white/5 px-3 text-sm font-semibold text-white hover:bg-white/10"
          >
            <span>{t('chat.hidden_requests')}</span>
            <span className="text-white/60">{hiddenCount}</span>
          </button>
        )}
        {conversations.length === 0 ? (
          folder === 'hidden_requests' ? (
            <EmptyState
              icon="comments"
              title={t('chat.no_hidden_requests')}
              message={t('chat.hidden_requests_desc')}
            />
          ) : folder === 'requests' ? (
            <EmptyState
              icon="comments"
              title={t('chat.no_requests')}
              message={t('chat.no_requests_desc')}
            />
          ) : (
            <EmptyState
              icon="comments"
              title={t('chat.no_messages')}
              message={t('chat.start_connecting')}
              action={{
                label: t('chat.send_message'),
                onClick: () => setIsNewChatOpen(true),
              }}
            />
          )
        ) : filteredConversations.length === 0 ? (
          <p className="text-center text-sm text-white/60 py-8">
            {t('chat.no_search_results')}
          </p>
        ) : (
          <div
            className="relative w-full"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
          >
            {virtualItems.map((virtualRow) => {
              const conv = filteredConversations[virtualRow.index];
              if (!conv) return null;

              const participants = conv.participants || [];
              const otherParticipant =
                participants.find((p: Participant) => p.profileId !== me?.id) ||
                participants[0];
              const myParticipant = participants.find(
                (p: Participant) => p.profileId === me?.id,
              );
              const otherProfile = otherParticipant?.profile;
              const otherUnavailable = isUnavailable(otherProfile);
              const status =
                otherParticipant && !otherUnavailable
                  ? userStatuses[otherParticipant.profileId]
                  : undefined;
              const isOnline = status?.isOnline ?? false;
              const lastMsg = conv.messages?.[0];
              const isActive = activeId === conv.id;
              const isUnread = Boolean(
                lastMsg &&
                  lastMsg.senderId !== me?.id &&
                  (!myParticipant?.lastReadAt ||
                    new Date(lastMsg.createdAt).getTime() >
                      new Date(myParticipant.lastReadAt).getTime()),
              );

              return (
                <div
                  key={conv.id}
                  ref={virtualizer.measureElement}
                  data-index={virtualRow.index}
                  className="absolute left-0 top-0 w-full px-0"
                  style={{ transform: `translateY(${virtualRow.start}px)` }}
                >
                  <Link to={`/direct/inbox/t/${conv.id}`}>
                    <div
                      className={`group relative flex items-center min-h-18 py-3 px-3 rounded-lg transition-all duration-300 ${
                        isActive
                          ? 'bg-white/10 shadow-lg shadow-black/20'
                          : 'hover:bg-white/5'
                      }`}
                    >
                      {isActive && (
                        <div className="absolute left-0 top-1/2 -translate-y-1/2 w-1.5 h-8 bg-linear-to-b from-brand-secondary to-brand-primary rounded-r-full shadow-[0_0_15px_rgba(var(--brand-primary-rgb),0.5)]" />
                      )}

                      <div className="relative shrink-0">
                        <UserAvatar
                          src={otherProfile?.avatar || undefined}
                          thumbnailUrl={otherProfile?.thumbnailUrl}
                          standardUrl={otherProfile?.standardUrl}
                          // Someone unavailable gets the neutral picture.
                          alt={
                            otherUnavailable
                              ? ''
                              : otherProfile?.username || 'User'
                          }
                          size="md"
                          isOnline={isOnline}
                        />
                      </div>

                      <div className="flex-1 min-w-0 ml-3">
                        <div className="flex justify-between items-center mb-0.5">
                          <span
                            className={`truncate text-sm ${isActive || isUnread ? 'font-semibold text-white' : 'font-medium text-white/80'}`}
                          >
                            {conv.name || personName(otherProfile, t)}
                          </span>
                          <span className="flex items-center gap-1.5 shrink-0 ml-2 text-white/60">
                            {/* The viewer's own: muted, and pinned on top. */}
                            {conv.mutedUntil &&
                              new Date(conv.mutedUntil).getTime() >
                                Date.now() && (
                                <BellOff
                                  size={13}
                                  aria-label={t('chat.preferences.muted')}
                                  role="img"
                                />
                              )}
                            {conv.pinnedAt && (
                              <Pin
                                size={13}
                                aria-label={t('chat.preferences.pinned')}
                                role="img"
                              />
                            )}
                            {lastMsg && (
                              <span
                                className={`text-xs font-semibold ${isActive ? 'text-brand-primary-text drop-shadow-[0_0_5px_rgba(var(--brand-primary-rgb),0.5)]' : 'text-white/60'}`}
                              >
                                {getTimeString(
                                  lastMsg.createdAt,
                                  i18n.language,
                                )}
                              </span>
                            )}
                          </span>
                        </div>
                        <div className="flex items-center text-xs">
                          <p
                            className={`truncate max-w-[85%] ${isActive ? 'text-white/80' : isUnread ? 'text-white font-bold' : 'text-white/60'}`}
                          >
                            {lastMsg ? (
                              <>
                                {lastMsg.senderId === me?.id && (
                                  <span className="mr-1 opacity-70">
                                    {t('chat.you')}
                                  </span>
                                )}
                                {renderMessageContent(lastMsg, t)}
                              </>
                            ) : (
                              <span className="italic opacity-50">
                                {t('chat.draft')}
                              </span>
                            )}
                            {!lastMsg?.content &&
                              lastMsg?.url &&
                              t('chat.media_attachment')}
                            {!lastMsg?.content &&
                              !lastMsg?.url &&
                              t('chat.started_chat')}
                          </p>
                          {isUnread && !isActive && (
                            <div className="ml-auto w-2.5 h-2.5 bg-brand-primary rounded-full shadow-[0_0_10px_rgba(var(--brand-primary),0.8)]" />
                          )}
                        </div>
                      </div>
                    </div>
                  </Link>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// In the language of the app, not the one of the browser.
function getTimeString(dateStr: string | Date, locale: string) {
  const date = new Date(dateStr);
  const now = new Date();
  const diff = now.getTime() - date.getTime();

  if (diff < 86400000 && now.getDate() === date.getDate()) {
    return date.toLocaleTimeString(locale, {
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  if (diff < 604800000) {
    return date.toLocaleDateString(locale, { weekday: 'short' });
  }
  return date.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}

function renderMessageContent(msg: Message, t: TFunction) {
  const preview = getMessagePreviewText(msg, t);
  return preview;
}
