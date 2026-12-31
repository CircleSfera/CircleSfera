import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  Image as ImageIcon,
  Mic,
  MoreVertical,
  Phone,
  Send,
  Smile,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { type ChatGif, gifsApi } from '../../services/gifs.service';
import { chatApi, uploadApi } from '../../services/index';
import { useAuthStore } from '../../stores/authStore';
import { useSocketStore } from '../../stores/socketStore';
import { useCallStore } from '../../stores/useCallStore';
import type { Conversation, Message, Participant } from '../../types';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { initialsAvatarUrl } from '../../utils/initialsAvatar';
import { logger } from '../../utils/logger';
import { pickNativeImage } from '../../utils/nativeFilePicker';
import { isLeftBehind, useTabLeftBehind } from '../../utils/sharedSession';
import { VoiceRecorder } from '../audio/VoiceRecorder';
import { EmptyState } from '../ErrorEmptyStates';
import { LoadingSpinner } from '../LoadingStates';
import ConfirmModal from '../modals/ConfirmModal';
import UserAvatar from '../UserAvatar';
import { Button } from '../ui';
import { BUTTON_ROW } from '../ui/buttonWidth';
import ChatDetailsModal from './ChatDetailsModal';
import type { ChatPreferenceValues } from './ChatPreferences';
import ChooseAdminSheet from './ChooseAdminSheet';
import { isStillIn, withGroupChange } from './conversationCache';
import ForwardMessageSheet from './ForwardMessageSheet';
import { GifPicker } from './GifPicker';
import GroupDetailsModal from './GroupDetailsModal';
import { adminCandidates, isNotice, needsSuccessor } from './groupAdmins';
import MessageBubble from './MessageBubble';
import {
  catchUpMessages,
  mergeServerMessagesWithOptimistic,
  upsertSentMessage,
} from './mergeChatMessages';
import { isUnavailable, personName } from './unavailable';

// Frequent emojis for the message box; phones already have their own keyboard.
// The longest message the server accepts.
const MESSAGE_MAX_LENGTH = 5000;
// The server's page of messages: a full one means there may be more before.
const MESSAGE_PAGE = 50;

const MESSAGE_EMOJIS = [
  '😀',
  '😂',
  '🥰',
  '😍',
  '😘',
  '😎',
  '🤔',
  '😅',
  '😢',
  '😭',
  '😡',
  '😮',
  '👍',
  '👎',
  '👏',
  '🙏',
  '💪',
  '🙌',
  '❤️',
  '🔥',
  '✨',
  '🎉',
  '💯',
  '👀',
  '😴',
  '🤗',
  '😉',
  '🤣',
  '💔',
  '✅',
];

export default function ChatWindow() {
  const { t } = useTranslation();
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const {
    socket,
    typingUsers,
    userStatuses,
    startTyping,
    stopTyping,
    markRead,
  } = useSocketStore();
  const profile = useAuthStore((state) => state.profile);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [conversation, setConversation] = useState<Conversation | null>(null);
  // The viewer's own mute or pin changed: the chat keeps the server's answer.
  const updateOwnPreferences = useCallback(
    (values: ChatPreferenceValues) =>
      setConversation((prev) => (prev ? { ...prev, ...values } : prev)),
    [],
  );
  const [isLoading, setIsLoading] = useState(true);
  // Older messages are read as the person scrolls up to the top.
  const [hasOlder, setHasOlder] = useState(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  // How many were added at the top by the last read further back, so the
  // view stays on the message the person was looking at.
  const prependedRef = useRef(0);
  // A read further back in flight, and the conversation it belongs to: an
  // answer that arrives after the person opened another conversation is
  // dropped, and a second scroll does not ask the same page again.
  const loadingOlderRef = useRef(false);
  const olderReadRef = useRef(0);
  const [isTyping, setIsTyping] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editingMessage, setEditingMessage] = useState<{
    id: string;
    text: string;
  } | null>(null);
  const [showMenu, setShowMenu] = useState(false);
  const [showGroupDetails, setShowGroupDetails] = useState(false);
  const [showChatDetails, setShowChatDetails] = useState(false);
  const [forwarding, setForwarding] = useState<Message | null>(null);
  const [pendingDelete, setPendingDelete] = useState<'me' | null>(null);
  // The only admin leaving a group first chooses who becomes admin.
  const [showChooseAdmin, setShowChooseAdmin] = useState(false);
  const [isLeavingGroup, setIsLeavingGroup] = useState(false);
  const [isDeletingConversation, setIsDeletingConversation] = useState(false);
  const [isEmojiPanelOpen, setIsEmojiPanelOpen] = useState(false);
  const [isGifPickerOpen, setIsGifPickerOpen] = useState(false);
  // The GIF button shows only when the server offers GIFs.
  const gifsOffered = useQuery({
    queryKey: ['gifs-status'],
    queryFn: async () => (await gifsApi.status()).data.available,
    staleTime: 5 * 60 * 1000,
  });

  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const lastMessageCountRef = useRef(0);
  const isPendingRequestRef = useRef(false);

  const messageVirtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 80,
    overscan: 10,
  });

  // A GIF goes on its own, with no text; the server keeps it as GIPHY
  // describes it.
  const handleGifSend = async (gif: ChatGif) => {
    setIsGifPickerOpen(false);
    if (!id) return;
    const tempId =
      Date.now().toString() + Math.random().toString(36).substring(2, 9);
    const tempMsg: Message = {
      id: tempId,
      content: '',
      conversationId: id,
      senderId: profile?.id || '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      gif,
      reactions: [],
      tempId,
    };
    setMessages((prev) => [...prev, tempMsg]);
    try {
      const res = await chatApi.sendMessage({
        conversationId: id,
        content: '',
        gifId: gif.id,
        tempId,
      });
      setMessages((prev) =>
        upsertSentMessage(prev, { ...res.data, tempId, content: '' }),
      );
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    } catch (err) {
      logger.error('Failed to send GIF:', err);
      setMessages((prev) => prev.filter((m) => m.tempId !== tempId));
      toast.error(t('chat.send_error'));
    }
  };

  const handleVoiceSend = async (voiceData: {
    voiceUrl: string;
    voiceDuration: number;
    voiceWaveform: number[];
  }) => {
    setIsRecording(false);
    const voiceLabel = t('chat.voice_note');
    const tempId =
      Date.now().toString() + Math.random().toString(36).substring(2, 9);
    const tempMsg: Message = {
      id: tempId,
      content: voiceLabel,
      conversationId: id || '',
      senderId: profile?.id || '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      voiceUrl: voiceData.voiceUrl,
      voiceDuration: voiceData.voiceDuration,
      voiceWaveform: voiceData.voiceWaveform,
      reactions: [],
      tempId,
    };
    setMessages((prev) => [...prev, tempMsg]);

    try {
      const res = await chatApi.sendMessage({
        conversationId: id,
        content: voiceLabel,
        voiceUrl: voiceData.voiceUrl,
        voiceDuration: voiceData.voiceDuration,
        voiceWaveform: voiceData.voiceWaveform,
        tempId,
      });
      setMessages((prev) =>
        upsertSentMessage(prev, {
          ...res.data,
          tempId,
          content: voiceLabel,
          voiceUrl: voiceData.voiceUrl,
          voiceDuration: voiceData.voiceDuration,
          voiceWaveform: voiceData.voiceWaveform,
        }),
      );
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    } catch (err) {
      logger.error('Failed to send voice message:', err);
      setMessages((prev) => prev.filter((m) => m.tempId !== tempId));
      toast.error(t('chat.send_error'));
    }
  };

  // Scroll to bottom helper
  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({
        top: scrollContainerRef.current.scrollHeight,
        behavior,
      });
    }
  }, []);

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
      // Another conversation was opened meanwhile: this answer is not its.
      if (read !== olderReadRef.current) return;
      setHasOlder(res.data.length >= MESSAGE_PAGE);
      const known = new Set(messages.map((m) => m.id));
      const older = res.data.filter((m) => !known.has(m.id));
      if (older.length === 0) return;
      prependedRef.current = older.length;
      setMessages((prev) => {
        const shown = new Set(prev.map((m) => m.id));
        return [...older.filter((m) => !shown.has(m.id)), ...prev];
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

  // Scroll to bottom on initial load and when new messages arrive
  useEffect(() => {
    void id;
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
        messageVirtualizer.scrollToIndex(added, { align: 'start' });
      });
      return;
    }

    const isNewMessage = messages.length > lastMessageCountRef.current;
    lastMessageCountRef.current = messages.length;

    requestAnimationFrame(() => {
      messageVirtualizer.scrollToIndex(messages.length - 1, {
        align: 'end',
        behavior: isNewMessage ? 'smooth' : 'auto',
      });
    });
  }, [messages.length, id, messageVirtualizer]);

  const handleEdit = useCallback((msg: Message, decryptedText: string) => {
    setEditingMessage({ id: msg.id!, text: decryptedText });
    setReplyTo(null);
    setInput(decryptedText);
    setTimeout(() => inputRef.current?.focus(), 50);
  }, []);

  const handleDelete = useCallback(
    async (messageId: string) => {
      try {
        await chatApi.deleteMessage(messageId);
        // Optimistic update
        setMessages((prev) =>
          prev.map((m) =>
            m.id === messageId
              ? { ...m, isDeleted: true, content: '', e2eKeys: undefined }
              : m,
          ),
        );
      } catch (err) {
        logger.error('Failed to delete message', err);
        toast.error(t('chat.delete_message_error'));
      }
    },
    [t],
  );

  // Smooth scroll helper for uploads and typing (legacy callers)
  useEffect(() => {
    if (isUploading && messages.length > 0) {
      scrollToBottom('smooth');
    }
  }, [isUploading, messages.length, scrollToBottom]);

  const currentProfileId = profile?.id || '';

  /** Tells the server, and the other person, that the chat was read. */
  const sayRead = useCallback(
    (conv: Conversation) => {
      if (!conv.id) return;
      chatApi
        .markAsRead(conv.id)
        .then(() => {
          queryClient.invalidateQueries({ queryKey: ['unreadMessages'] });
        })
        .catch((err) => {
          logger.error('Failed to mark conversation as read', err);
        });
      if (conv.isGroup) return;
      const other = conv.participants?.find(
        (p: Participant) => p.profileId !== currentProfileId,
      );
      if (other) markRead(conv.id, other.profileId);
    },
    [currentProfileId, markRead, queryClient],
  );

  useEffect(() => {
    if (!id || !currentProfileId) return;
    let cancelled = false;
    setMessages([]);
    setConversation(null);
    setIsLoading(true);
    setHasOlder(false);
    prependedRef.current = 0;
    // A read further back of the conversation left behind no longer counts.
    olderReadRef.current += 1;
    loadingOlderRef.current = false;
    setIsLoadingOlder(false);

    chatApi
      .getMessages(id)
      .then((res) => {
        if (cancelled) return;
        // A full page means there may be more before it.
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
        if (cancelled) return;
        const conv = res.data;
        if (conv) {
          setConversation(conv);

          const myParticipant = conv.participants?.find(
            (p: Participant) => p.profileId === currentProfileId,
          );

          if (myParticipant?.hasAccepted !== false) sayRead(conv);
        }
      })
      .catch((err) => {
        logger.error('Failed to load conversation', err);
      });

    return () => {
      cancelled = true;
    };
  }, [id, currentProfileId, sayRead]);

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
        // A read further back in flight may not follow from these.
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
      if (msg.conversationId === id && isNotice(msg)) {
        setMessages((prev) =>
          prev.some((m) => m.id === msg.id) ? prev : [...prev, msg],
        );
        // The member it names is admin from now on.
        setConversation((prev) =>
          prev
            ? {
                ...prev,
                participants: prev.participants.map((p: Participant) =>
                  p.profileId === msg.senderId ? { ...p, isAdmin: true } : p,
                ),
              }
            : prev,
        );
        return;
      }
      if (msg.conversationId === id) {
        setMessages((prev) => upsertSentMessage(prev, msg));

        // Nobody reads it in a tab left behind by another one.
        if (!isPendingRequestRef.current && !isLeftBehind()) {
          // Persist read status in database on new message while window is open
          chatApi
            .markAsRead(id)
            .then(() => {
              queryClient.invalidateQueries({ queryKey: ['unreadMessages'] });
            })
            .catch((err) => {
              logger.error('Failed to mark conversation as read', err);
            });

          if (msg.senderId !== profile?.id) {
            markRead(id, msg.senderId);
          }
        }
      }
    };

    const handleReaction = (data: {
      messageId: string;
      profileId?: string;
      userId?: string;
      reaction: string;
    }) => {
      const reactorId = data.profileId ?? data.userId;
      if (!reactorId) return;
      setMessages((prev) =>
        prev.map((msg) => {
          if (msg.id === data.messageId) {
            const reactions = msg.reactions || [];
            const existingIdx = reactions.findIndex(
              (r) => (r.profileId ?? r.userId) === reactorId,
            );
            const newReactions = [...reactions];
            if (existingIdx !== -1) {
              newReactions[existingIdx] = {
                ...newReactions[existingIdx],
                reaction: data.reaction,
              };
            } else {
              newReactions.push({
                id: Date.now().toString(),
                reaction: data.reaction,
                profileId: reactorId,
              });
            }
            return { ...msg, reactions: newReactions };
          }
          return msg;
        }),
      );
    };

    const handleMessagesRead = (data: {
      conversationId: string;
      profileId?: string;
      userId?: string;
      readAt: string;
    }) => {
      const readerId = data.profileId ?? data.userId;
      if (!readerId || data.conversationId !== id) return;
      setConversation((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          participants: prev.participants.map((p: Participant) =>
            p.profileId === readerId ? { ...p, lastReadAt: data.readAt } : p,
          ),
        };
      });
    };

    const handleMessageEdited = (editedMsg: Message) => {
      if (editedMsg.conversationId === id) {
        setMessages((prev) =>
          prev.map((m) => (m.id === editedMsg.id ? editedMsg : m)),
        );
      }
    };

    const handleMessageDeleted = (data: { messageId: string }) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === data.messageId
            ? { ...m, isDeleted: true, content: '', e2eKeys: undefined }
            : m,
        ),
      );
    };

    // The group changed its name, photo, members or admins. Whoever was taken
    // out of it cannot write in it any more: the chat closes and says why.
    const handleGroupChange = (changed: Conversation) => {
      if (changed.id !== id) return;
      if (currentProfileId && !isStillIn(changed, currentProfileId)) {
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
  }, [
    socket,
    id,
    markRead,
    queryClient,
    profile?.id,
    currentProfileId,
    navigate,
    t,
  ]);

  // Helper to get display name/avatar
  const getChatInfo = () => {
    if (!conversation || !profile)
      return {
        name: t('chat.chat'),
        username: '',
        avatar: null,
        isGroup: false,
        userId: null,
      };

    if (conversation.isGroup) {
      return {
        name: conversation.name || t('chat.group_chat'),
        username: t('chat.members', {
          count: conversation.participants.length,
        }),
        avatar: null,
        isGroup: true,
        participants: conversation.participants,
        userId: null,
      };
    }

    const myUsername = profile.username?.toLowerCase();
    const myId = profile.id;

    const others = conversation.participants.filter((p: Participant) => {
      const pUsername = p.profile?.username?.toLowerCase();
      const pId = p.profileId;
      return pUsername !== myUsername && pId !== myId;
    });

    const otherParticipant =
      others.length > 0 ? others[0] : conversation.participants[0];
    const otherProfile = otherParticipant?.profile;
    const unavailable = isUnavailable(otherProfile);

    return {
      name: personName(otherProfile, t),
      username: unavailable ? '' : otherProfile?.username || '',
      avatar: unavailable ? null : otherProfile?.avatar,
      unavailable,
      thumbnailUrl: otherProfile?.thumbnailUrl,
      standardUrl: otherProfile?.standardUrl,
      isGroup: false,
      otherProfileId: otherParticipant?.profileId ?? null,
    };
  };

  const chatInfo = getChatInfo();

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setInput(e.target.value);

    if (!socket || !id || !profile) return;

    // Only send typing indicators for 1-on-1 for now
    if (!chatInfo.isGroup && chatInfo.otherProfileId) {
      if (!isTyping) {
        setIsTyping(true);
        startTyping(id, chatInfo.otherProfileId);
      }

      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);

      typingTimeoutRef.current = setTimeout(() => {
        setIsTyping(false);
        stopTyping(id, chatInfo.otherProfileId!);
      }, 2000);
    }
  };

  // Cleanup typing status when unmounting or changing chat
  useEffect(() => {
    return () => {
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      if (isTyping && id && chatInfo.otherProfileId && !chatInfo.isGroup) {
        stopTyping(id, chatInfo.otherProfileId);
      }
    };
  }, [id, chatInfo.otherProfileId, chatInfo.isGroup, isTyping, stopTyping]);

  // Puts the emoji where the cursor is and leaves the cursor after it. The
  // box's own limit does not stop text put in by code, so it is checked here.
  const insertEmoji = (emoji: string) => {
    const box = inputRef.current;
    const start = box?.selectionStart ?? input.length;
    const end = box?.selectionEnd ?? input.length;
    if (input.length - (end - start) + emoji.length > MESSAGE_MAX_LENGTH) {
      return;
    }
    setInput(input.slice(0, start) + emoji + input.slice(end));
    requestAnimationFrame(() => {
      box?.focus();
      box?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };

  const handleReply = (msg: Message) => {
    setReplyTo(msg);
    inputRef.current?.focus();
  };

  const myParticipant = conversation?.participants?.find(
    (p: Participant) => p.profileId === profile?.id,
  );
  const isPendingRequest = myParticipant?.hasAccepted === false;
  // A block either way with anyone of the conversation: the server refuses
  // to send, so the composer is not offered.
  const cannotWrite = !!conversation?.participants.some(
    (p: Participant) => p.profileId !== profile?.id && isUnavailable(p.profile),
  );
  isPendingRequestRef.current = isPendingRequest;

  const handleAcceptRequest = async () => {
    if (!id) return;
    try {
      await chatApi.acceptRequest(id);
      setConversation((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          participants: prev.participants.map((p) =>
            p.profileId === profile?.id ? { ...p, hasAccepted: true } : p,
          ),
        };
      });
      await chatApi.markAsRead(id);
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      queryClient.invalidateQueries({ queryKey: ['unreadMessages'] });
      toast.success(t('chat.request_accepted'));
    } catch (err) {
      logger.error('Failed to accept message request', err);
      toast.error(t('chat.request_accept_error'));
    }
  };

  const handleDeclineRequest = async () => {
    if (!id) return;
    try {
      await chatApi.declineRequest(id);
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      toast.success(t('chat.request_declined'));
      navigate('/direct/inbox');
    } catch (err) {
      logger.error('Failed to decline message request', err);
      toast.error(t('chat.request_decline_error'));
    }
  };

  const cancelReply = () => {
    setReplyTo(null);
  };

  const sendReaction = (messageId: string, emoji: string) => {
    if (!socket || !id) return;
    socket.emit('send_reaction', {
      messageId,
      conversationId: id,
      reaction: emoji,
    });

    setMessages((prev) =>
      prev.map((msg) => {
        if (msg.id === messageId) {
          const reactions = msg.reactions || [];
          const myId = profile?.id;
          const baseReactions = reactions.filter(
            (r) => (r.profileId ?? r.userId) !== myId,
          );
          const myExisting = reactions.find(
            (r) => (r.profileId ?? r.userId) === myId,
          );

          const newReactions = [...baseReactions];

          if (myExisting && myExisting.reaction === emoji) {
            // Toggle off
          } else {
            newReactions.push({
              id: Date.now().toString(),
              reaction: emoji,
              profileId: myId ?? '',
            });
          }

          return { ...msg, reactions: newReactions };
        }
        return msg;
      }),
    );
  };

  // Deleting asks first: it cannot be undone, and "for everyone" removes the
  // conversation for the other people too.
  const deleteConversation = async () => {
    if (!id || !pendingDelete) return;
    setIsDeletingConversation(true);
    try {
      await chatApi.deleteConversation(id, pendingDelete);
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      navigate('/direct/inbox');
    } catch (error) {
      logger.error('Failed to delete conversation', error);
      toast.error(t('chat.delete_chat_error'));
    } finally {
      setIsDeletingConversation(false);
      setPendingDelete(null);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !id || !profile) return;

    if (file.size > 50 * 1024 * 1024) {
      toast.error(t('chat.file_too_large'));
      return;
    }

    setIsUploading(true);
    const tempId =
      Date.now().toString() + Math.random().toString(36).substring(2, 9);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const uploadRes = await uploadApi.upload(formData);

      const mediaPayload = {
        text: t('chat.sent_image'),
        originalName: file.name,
        originalType: file.type,
      };

      const finalContent = JSON.stringify(mediaPayload);

      const tempMsg: Message = {
        id: tempId,
        content: JSON.stringify(mediaPayload), // Plaintext locally
        conversationId: id,
        senderId: profile?.id || '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        url: uploadRes.data.url,
        mediaType: 'image', // UI fallback
        reactions: [],
        tempId,
      };
      setMessages((prev) => [...prev, tempMsg]);

      const res = await chatApi.sendMessage({
        conversationId: id,
        content: finalContent,
        mediaUrl: uploadRes.data.url,
        mediaType: 'image',
        tempId,
      });
      setMessages((prev) =>
        upsertSentMessage(prev, {
          ...res.data,
          tempId,
          content: finalContent,
          url: uploadRes.data.url,
          mediaType: 'image',
        }),
      );
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    } catch (err) {
      logger.error('Upload failed', err);
      setMessages((prev) => prev.filter((m) => m.tempId !== tempId));
      toast.error(t('chat.send_error'));
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const sendMessage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || !id || !profile) return;
    if (input.length > MESSAGE_MAX_LENGTH) return;

    const tempId =
      Date.now().toString() + Math.random().toString(36).substring(2, 9);

    const tempMsg: Message = {
      id: tempId,
      content: input,
      conversationId: id,
      senderId: currentProfileId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      sender: profile ?? undefined,
      replyToId: replyTo?.id,
      replyTo: replyTo ?? undefined,
      tempId,
    };

    const plaintext = input;

    if (!editingMessage) {
      setMessages((prev) => [...prev, tempMsg]);
    }

    const doSend = async () => {
      try {
        if (editingMessage) {
          // The live event brings the same message; applying the answer
          // keeps the text right when the live connection is down.
          const res = await chatApi.editMessage(editingMessage.id, plaintext);
          const edited = res.data;
          if (edited?.id) {
            setMessages((prev) =>
              prev.map((m) => (m.id === edited.id ? edited : m)),
            );
          }
        } else {
          const res = await chatApi.sendMessage({
            conversationId: id,
            content: plaintext,
            replyToId: replyTo?.id,
            tempId,
          });
          setMessages((prev) =>
            upsertSentMessage(prev, {
              ...res.data,
              tempId,
              content: plaintext,
              replyTo: tempMsg.replyTo,
            }),
          );
          queryClient.invalidateQueries({ queryKey: ['conversations'] });
        }
      } catch (err) {
        logger.error('Failed to send E2E message', err);
        setMessages((prev) => prev.filter((m) => m.tempId !== tempId));
        // Give the text back so it is not lost, unless something new was typed.
        setInput((current) => current || plaintext);
        toast.error(t('chat.send_error'));
      }
    };

    doSend();

    setInput('');
    setReplyTo(null);
    setEditingMessage(null);
    setIsEmojiPanelOpen(false);
    setIsTyping(false);
    if (!chatInfo.isGroup && chatInfo.otherProfileId) {
      stopTyping(id, chatInfo.otherProfileId);
    }
  };

  const getTypingText = () => {
    if (!id || !conversation || !typingUsers[id]) return null;
    const typingIds = typingUsers[id].filter((uid) => uid !== currentProfileId);
    if (typingIds.length === 0) return null;

    if (chatInfo.isGroup) {
      if (typingIds.length === 1) {
        const user = conversation.participants.find(
          (p: Participant) => p.profileId === typingIds[0],
        );
        return t('chat.is_typing', { username: user?.profile.username });
      }
      return t('chat.people_typing', { count: typingIds.length });
    } else {
      return (
        <div className="flex items-center gap-1 opacity-80 mt-0.5">
          <span className="text-xs text-brand-primary-text font-bold tracking-wider">
            {t('chat.typing')}
          </span>
          <div className="flex items-center gap-0.5 pt-1">
            <motion.div
              animate={{ y: [0, -3, 0] }}
              transition={{ repeat: Infinity, duration: 0.6, delay: 0 }}
              className="w-1 h-1 bg-brand-primary rounded-full"
            />
            <motion.div
              animate={{ y: [0, -3, 0] }}
              transition={{ repeat: Infinity, duration: 0.6, delay: 0.2 }}
              className="w-1 h-1 bg-brand-primary rounded-full"
            />
            <motion.div
              animate={{ y: [0, -3, 0] }}
              transition={{ repeat: Infinity, duration: 0.6, delay: 0.4 }}
              className="w-1 h-1 bg-brand-primary rounded-full"
            />
          </div>
        </div>
      );
    }
  };

  const getStatusText = () => {
    if (chatInfo.isGroup) {
      return t('chat.members', {
        count: conversation?.participants.length || 0,
      });
    }

    // Someone unavailable shows no presence.
    if (chatInfo.otherProfileId && !chatInfo.unavailable) {
      const socketStatus = userStatuses[chatInfo.otherProfileId];
      if (socketStatus) {
        if (socketStatus.isOnline)
          return <span className="text-green-500">{t('chat.active_now')}</span>;
        if (socketStatus.lastSeenAt) {
          const diff = Date.now() - new Date(socketStatus.lastSeenAt).getTime();
          const mins = Math.floor(diff / 60000);
          if (mins < 60) return t('chat.active_mins_ago', { mins });
          const hours = Math.floor(mins / 60);
          if (hours < 24) return t('chat.active_hours_ago', { hours });
          return t('chat.active_recently');
        }
      }
    }
    return null;
  };

  const showGroupChange = (changed: Conversation) =>
    setConversation((prev) =>
      prev ? withGroupChange(prev, changed) : changed,
    );

  const handleUpdateGroup = async (data: {
    name?: string;
    avatarUrl?: string | null;
  }) => {
    if (!id) return;
    try {
      const res = await chatApi.updateGroup(id, data);
      showGroupChange(res.data);
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    } catch (err) {
      logger.error('Failed to update group', err);
      toast.error(apiErrorMessage(err, t, 'chat.update_group_error'));
    }
  };

  const handleRemoveParticipant = async (userId: string) => {
    if (!id) return;
    try {
      const res = await chatApi.removeParticipant(id, userId);
      showGroupChange(res.data);
    } catch (err) {
      logger.error('Failed to remove participant', err);
      toast.error(apiErrorMessage(err, t, 'chat.update_group_error'));
    }
  };

  const handleMakeAdmin = async (profileId: string) => {
    if (!id) return;
    try {
      const res = await chatApi.makeAdmin(id, profileId);
      showGroupChange(res.data);
    } catch (err) {
      logger.error('Failed to make a member admin', err);
      toast.error(apiErrorMessage(err, t, 'chat.make_admin_error'));
    }
  };

  // With a member named, they become admin and the person leaves, together.
  const handleLeaveGroup = async (successorId?: string) => {
    if (!id) return;
    setIsLeavingGroup(true);
    try {
      await (successorId
        ? chatApi.leaveGroup(id, successorId)
        : chatApi.leaveGroup(id));
      setShowChooseAdmin(false);
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      navigate('/direct/inbox');
    } catch (err) {
      logger.error('Failed to leave group', err);
      toast.error(apiErrorMessage(err, t, 'chat.leave_group_error'));
    } finally {
      setIsLeavingGroup(false);
    }
  };

  // From the group's details: the only admin first chooses the next one.
  const requestLeaveGroup = () => {
    if (conversation && needsSuccessor(conversation, currentProfileId)) {
      setShowGroupDetails(false);
      setShowChooseAdmin(true);
      return;
    }
    void handleLeaveGroup();
  };

  // A notice from the app, in the reader's language: who is now admin.
  const noticeText = (msg: Message) => {
    if (msg.senderId === currentProfileId) return t('chat.notice.you_admin');
    const member = conversation?.participants.find(
      (p: Participant) => p.profileId === msg.senderId,
    );
    // Someone in a block with the viewer is named unavailable, as
    // everywhere in the conversation.
    const name =
      isUnavailable(member?.profile) || isUnavailable(msg.sender)
        ? t('chat.unavailable_user')
        : member?.profile?.fullName ||
          member?.profile?.username ||
          msg.sender?.username ||
          t('chat.notice.someone');
    return t('chat.notice.admin_granted', { name });
  };

  return (
    <div className="flex flex-col h-full min-h-0 flex-1 bg-surface-elevated relative overflow-hidden">
      {/* Details Header */}
      <div className="px-4 md:px-6 pt-[max(0.75rem,env(safe-area-inset-top,0px))] md:pt-[calc(1.2rem+env(safe-area-inset-top,0px))] pb-3 flex items-center justify-between bg-black/20 backdrop-blur-2xl border-b border-white/10 relative z-30 shrink-0 shadow-2xl w-full">
        <div className="flex items-center gap-3 md:gap-4 min-w-0 flex-1 mr-4">
          <Link
            to="/direct/inbox"
            className="md:hidden w-11 h-11 flex items-center justify-center text-white/80 hover:text-white transition-all -ml-2 rounded-full hover:bg-white/10 active:scale-95 shrink-0"
            aria-label={t('chat.back_to_inbox')}
          >
            <ArrowLeft size={24} strokeWidth={2} />
          </Link>
          {conversation ? (
            <button
              type="button"
              className="min-h-11 flex items-center gap-3 md:gap-4 cursor-pointer group min-w-0 flex-1 appearance-none bg-transparent border-none p-0 text-left"
              onClick={() =>
                // The header opens the details of the conversation; the way
                // to the profile is inside them.
                chatInfo.isGroup
                  ? setShowGroupDetails(true)
                  : setShowChatDetails(true)
              }
            >
              {chatInfo.isGroup ? (
                <div className="w-9 h-9 md:w-10 md:h-10 shrink-0 rounded-full bg-white/10 flex items-center justify-center overflow-hidden">
                  {conversation.avatarUrl ? (
                    <img
                      src={conversation.avatarUrl}
                      alt={chatInfo.name || t('common.alt.group')}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="grid grid-cols-2 gap-0.5 w-full h-full">
                      {conversation.participants
                        .slice(0, 4)
                        .map((p: Participant) => (
                          <img
                            key={p.id}
                            src={
                              p.profile?.thumbnailUrl ||
                              p.profile?.avatar ||
                              initialsAvatarUrl(p.profile?.username ?? '')
                            }
                            className="w-full h-full object-cover"
                            alt={p.profile?.username || t('chat.user')}
                            loading="lazy"
                          />
                        ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="relative shrink-0">
                  <UserAvatar
                    className="w-9 h-9 md:w-10 md:h-10 transition-all hover:opacity-90 shadow-lg shadow-black/20"
                    src={chatInfo.avatar || undefined}
                    thumbnailUrl={chatInfo.thumbnailUrl || undefined}
                    standardUrl={chatInfo.standardUrl || undefined}
                    // By username, like everywhere else: the same person shows
                    // the same initials on every screen.
                    alt={
                      chatInfo.unavailable
                        ? ''
                        : chatInfo.username || chatInfo.name
                    }
                    isOnline={
                      chatInfo.otherProfileId && !chatInfo.unavailable
                        ? userStatuses[chatInfo.otherProfileId]?.isOnline
                        : false
                    }
                  />
                </div>
              )}

              <div className="flex flex-col justify-center gap-0.5 min-w-0 flex-1">
                <div className="font-bold text-white leading-tight text-xs md:text-[15px] group-hover:text-white transition-colors tracking-tight wrap-break-word flex items-center gap-1.5">
                  <span>{chatInfo.name}</span>
                </div>
                <div className="text-xs md:text-[12px] font-semibold flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0 text-white/60">
                  {!chatInfo.isGroup && chatInfo.username && (
                    <span className="break-all hover:text-white transition-colors">
                      @{chatInfo.username}
                    </span>
                  )}
                  {!chatInfo.isGroup && chatInfo.username && (
                    <span className="shrink-0 hidden xs:inline">•</span>
                  )}
                  <span className="wrap-break-word">{getStatusText()}</span>
                </div>
              </div>
            </button>
          ) : (
            <div className="flex items-center gap-4 animate-pulse min-w-0 flex-1">
              <div className="w-9 h-9 md:w-10 md:h-10 shrink-0 rounded-full bg-white/10"></div>
              <div className="space-y-2 flex-1 min-w-0">
                <div className="h-4 w-32 max-w-full bg-white/10 rounded-sm"></div>
                <div className="h-3 w-16 bg-white/10 rounded-sm"></div>
              </div>
            </div>
          )}
        </div>

        {/* Header Actions */}
        <div className="flex items-center gap-1 md:gap-2 text-white/80 relative shrink-0">
          {/* Call Actions */}
          {!chatInfo.isGroup &&
            chatInfo.otherProfileId &&
            !chatInfo.unavailable && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const targetUser = {
                      id: chatInfo.otherProfileId!,
                      profile: {
                        username: chatInfo.username,
                        fullName: chatInfo.name,
                        avatar: chatInfo.avatar,
                      },
                    };
                    useCallStore
                      .getState()
                      .initiateCall(
                        chatInfo.otherProfileId!,
                        'audio',
                        targetUser,
                      );
                  }}
                  className="w-11 h-11 flex items-center justify-center hover:text-white text-white/60 transition-all rounded-full hover:bg-white/10 active:scale-90"
                  aria-label={t('chat.audio_call')}
                >
                  <Phone size={20} strokeWidth={2} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const targetUser = {
                      id: chatInfo.otherProfileId!,
                      profile: {
                        username: chatInfo.username,
                        fullName: chatInfo.name,
                        avatar: chatInfo.avatar,
                      },
                    };
                    useCallStore
                      .getState()
                      .initiateCall(
                        chatInfo.otherProfileId!,
                        'video',
                        targetUser,
                      );
                  }}
                  className="w-11 h-11 flex items-center justify-center hover:text-white text-white/60 transition-all rounded-full hover:bg-white/10 active:scale-90"
                  aria-label={t('chat.video_call')}
                >
                  <Video size={24} strokeWidth={2} />
                </button>
              </>
            )}
          <div className="relative ml-1">
            {showMenu && (
              <button
                type="button"
                className="fixed inset-0 z-40 bg-transparent cursor-default border-none p-0 w-screen h-screen"
                onClick={() => setShowMenu(false)}
                aria-label={t('common.close_menu')}
              />
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setShowMenu(!showMenu);
              }}
              className="w-11 h-11 flex items-center justify-center hover:text-white text-white/60 transition-all rounded-full hover:bg-white/10 active:bg-white/20 relative z-50"
              aria-label={t('chat.more_options')}
            >
              <MoreVertical size={22} strokeWidth={2} />
            </button>

            <AnimatePresence>
              {showMenu && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.95, y: -10 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95, y: -10 }}
                  className="absolute right-0 top-full mt-2 w-56 bg-surface-high border border-white/10 rounded-lg shadow-2xl overflow-hidden z-50 backdrop-blur-2xl"
                >
                  {/* Deleting a chat removes it from your inbox only; in a
                      group it is leaving it. Nobody deletes it for others. */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowMenu(false);
                      if (
                        conversation &&
                        needsSuccessor(conversation, currentProfileId)
                      ) {
                        setShowChooseAdmin(true);
                      } else {
                        setPendingDelete('me');
                      }
                    }}
                    className="w-full min-h-11 text-left px-4 text-sm text-brand-secondary hover:bg-brand-secondary/10 transition-colors flex items-center gap-3 font-medium"
                  >
                    <Trash2 size={16} />
                    {chatInfo.isGroup
                      ? t('chat.group_details.leave_group')
                      : t('chat.delete_for_me')}
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      {/* Messages Area */}
      <div
        ref={scrollContainerRef}
        onScroll={(e) => {
          if (e.currentTarget.scrollTop < 200) void loadOlder();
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
            style={{ height: `${messageVirtualizer.getTotalSize()}px` }}
          >
            {messageVirtualizer.getVirtualItems().map((virtualRow) => {
              const msg = messages[virtualRow.index];
              if (!msg) return null;
              const idx = virtualRow.index;
              if (isNotice(msg)) {
                return (
                  <div
                    key={msg.id}
                    ref={messageVirtualizer.measureElement}
                    data-index={virtualRow.index}
                    className="absolute left-0 top-0 w-full px-0"
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    <p className="mx-auto my-2 max-w-[85%] text-center text-xs text-white/60">
                      {noticeText(msg)}
                    </p>
                  </div>
                );
              }
              const isMe = msg.senderId === currentProfileId;
              const isSeq =
                idx > 0 &&
                !isNotice(messages[idx - 1]) &&
                messages[idx - 1].senderId === msg.senderId;
              const showAvatar = !isMe && !isSeq;

              const othersReadAt =
                conversation?.participants
                  .filter((p: Participant) => p.profileId !== currentProfileId)
                  .map((p: Participant) =>
                    new Date(p.lastReadAt || 0).getTime(),
                  ) || [];
              const maxReadAt =
                othersReadAt.length > 0 ? Math.max(...othersReadAt) : 0;
              const isRead = new Date(msg.createdAt).getTime() <= maxReadAt;

              return (
                <div
                  key={msg.id || msg.tempId}
                  ref={messageVirtualizer.measureElement}
                  data-index={virtualRow.index}
                  className="absolute left-0 top-0 w-full px-0"
                  style={{ transform: `translateY(${virtualRow.start}px)` }}
                >
                  <MessageBubble
                    msg={msg}
                    isMe={isMe}
                    isSeq={isSeq}
                    showAvatar={showAvatar}
                    onReply={handleReply}
                    onReact={sendReaction}
                    onEdit={handleEdit}
                    onDelete={handleDelete}
                    onForward={setForwarding}
                    isRead={isRead}
                    currentUserId={currentProfileId}
                  />
                </div>
              );
            })}
          </div>
        )}

        {getTypingText() && (
          <div className="flex justify-start my-2 ml-2">
            <div className="bg-white/5 border border-white/10 rounded-lg px-2 py-1 rounded-bl-sm">
              {getTypingText()}
            </div>
          </div>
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

      {/* Input Area */}
      <div className="px-4 md:px-6 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] pt-3 bg-transparent relative z-30 shrink-0 w-full">
        <AnimatePresence>
          {replyTo && !editingMessage && (
            <motion.div
              initial={{ opacity: 0, y: 10, height: 0 }}
              animate={{ opacity: 1, y: 0, height: 'auto' }}
              exit={{ opacity: 0, y: 10, height: 0 }}
              className="flex items-center justify-between bg-white/5 p-3 rounded-t-[20px] border-x border-t border-white/10 -mb-4 pb-5 pt-3 px-4 mx-2 backdrop-blur-md relative z-0"
            >
              <div className="flex flex-col text-sm border-l-2 border-purple-500 pl-3">
                <div className="flex items-center gap-2">
                  <span className="text-purple-400 font-semibold text-xs">
                    {t('chat.replying_to', {
                      username: replyTo.sender?.username ?? t('chat.user'),
                    })}
                  </span>
                </div>
                <span className="text-white/80 line-clamp-1 text-xs mt-0.5">
                  {replyTo.content?.includes('"ciphertext"')
                    ? `🔒 ${t('chat.secure_message')}`
                    : replyTo.content || t('chat.attachment')}
                </span>
              </div>
              <button
                type="button"
                onClick={cancelReply}
                className="p-1 bg-black/40 hover:bg-white/10 rounded-full text-white/80 hover:text-white transition-colors border border-white/10"
                aria-label={t('chat.cancel_reply')}
              >
                <X size={14} strokeWidth={2.5} />
              </button>
            </motion.div>
          )}
          {editingMessage && (
            <motion.div
              initial={{ opacity: 0, y: 10, height: 0 }}
              animate={{ opacity: 1, y: 0, height: 'auto' }}
              exit={{ opacity: 0, y: 10, height: 0 }}
              className="flex items-center justify-between bg-blue-500/10 p-3 rounded-t-[20px] border-x border-t border-blue-500/20 -mb-4 pb-5 pt-3 px-4 mx-2 backdrop-blur-md relative z-0"
            >
              <div className="flex flex-col text-sm border-l-2 border-blue-500 pl-3">
                <div className="flex items-center gap-2">
                  <span className="text-blue-400 font-semibold text-xs">
                    {t('chat.editing_message')}
                  </span>
                </div>
                <span className="text-white/80 line-clamp-1 text-xs mt-0.5">
                  {editingMessage.text}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingMessage(null);
                  setInput('');
                }}
                className="p-1 bg-black/40 hover:bg-white/10 rounded-full text-white/80 hover:text-white transition-colors border border-white/10"
                aria-label={t('chat.cancel_edit')}
              >
                <X size={14} strokeWidth={2.5} />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="relative z-10">
          {isRecording ? (
            <VoiceRecorder
              onSendVoice={handleVoiceSend}
              onCancel={() => setIsRecording(false)}
            />
          ) : cannotWrite ? (
            // Someone of the conversation is in a block with the viewer:
            // it stays readable, nobody can write in it.
            <p
              role="status"
              className="p-4 glass-panel border border-white/10 rounded-2xl text-center text-sm text-white/80"
            >
              {t('chat.cannot_write_blocked')}
            </p>
          ) : isPendingRequest ? (
            <div className="flex flex-col items-center gap-3 p-4 glass-panel border border-white/10 rounded-2xl shadow-2xl shadow-black/50">
              <div className="text-center">
                <p className="text-sm font-semibold text-white">
                  {t('chat.request_title')}
                </p>
                <p className="text-xs text-white/60 mt-1 max-w-md">
                  {t('chat.request_description')}
                </p>
              </div>
              <div className={`${BUTTON_ROW} flex-wrap items-center gap-3`}>
                <Button
                  variant="danger"
                  type="button"
                  onClick={handleDeclineRequest}
                >
                  {t('chat.decline', 'Rechazar')}
                </Button>
                <Button
                  variant="primary"
                  type="button"
                  onClick={handleAcceptRequest}
                >
                  {t('chat.accept', 'Aceptar')}
                </Button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={sendMessage}
              className={`flex items-end gap-1 glass-panel p-1 rounded-2xl border border-white/10 shadow-2xl shadow-black/50 focus-within:border-brand-primary/50 focus-within:shadow-[0_0_20px_rgba(140, 82, 255,0.2)] transition-all duration-300 ${replyTo ? 'rounded-t-[10px] border-t-0' : ''}`}
            >
              <input
                type="file"
                ref={fileInputRef}
                className="hidden"
                accept="image/*"
                onChange={handleFileUpload}
              />

              <button
                type="button"
                onClick={async (e) => {
                  e.preventDefault();
                  const handled = await pickNativeImage(fileInputRef);
                  if (!handled) {
                    fileInputRef.current?.click();
                  }
                }}
                className="p-3 rounded-full text-white/60 hover:text-white hover:bg-white/10 transition-colors shrink-0 mb-0.5 ml-0.5"
                aria-label={t('chat.attach_image')}
              >
                <ImageIcon size={22} strokeWidth={1.5} />
              </button>

              <textarea
                ref={inputRef}
                value={input}
                maxLength={MESSAGE_MAX_LENGTH}
                onChange={(e) => {
                  handleInputChange(e);
                  e.target.style.height = 'auto';
                  e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    if (input.trim())
                      sendMessage(e as unknown as React.FormEvent);
                  }
                }}
                rows={1}
                className="flex-1 bg-transparent border-none py-3 px-2 text-white placeholder-white/40 focus:ring-0 text-[15px] resize-none overflow-hidden custom-scrollbar max-h-30 min-h-12"
                placeholder={t('chat.type_message')}
              />

              {gifsOffered.data && (
                <button
                  type="button"
                  onClick={() => setIsGifPickerOpen(true)}
                  aria-label={t('chat.send_gif')}
                  className="min-h-11 min-w-11 px-2 rounded-full text-xs font-bold tracking-wide text-white/60 hover:text-white hover:bg-white/10 transition-colors shrink-0 mb-0.5"
                >
                  GIF
                </button>
              )}

              <div className="relative shrink-0 mb-0.5">
                <button
                  type="button"
                  onClick={() => setIsEmojiPanelOpen((open) => !open)}
                  aria-label={t('chat.add_emoji')}
                  aria-expanded={isEmojiPanelOpen}
                  className={`p-3 rounded-full transition-colors ${
                    isEmojiPanelOpen
                      ? 'text-brand-primary-text bg-brand-primary/15'
                      : 'text-white/60 hover:text-white hover:bg-white/10'
                  }`}
                >
                  <Smile size={22} strokeWidth={1.5} />
                </button>
                {isEmojiPanelOpen && (
                  <fieldset className="absolute bottom-full right-0 mb-2 w-72 max-w-[calc(100vw-2rem)] glass-panel rounded-2xl border border-white/10 shadow-2xl shadow-black/50 p-2 grid grid-cols-6 z-20">
                    <legend className="sr-only">{t('chat.emoji_panel')}</legend>
                    {MESSAGE_EMOJIS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => insertEmoji(emoji)}
                        className="h-11 w-11 flex items-center justify-center rounded-lg text-xl hover:bg-white/10 transition-colors"
                      >
                        {emoji}
                      </button>
                    ))}
                  </fieldset>
                )}
              </div>

              {input.trim() || isUploading ? (
                <motion.button
                  type="submit"
                  initial={{ scale: 0 }}
                  animate={{ scale: 1 }}
                  disabled={!input.trim() && !isUploading}
                  className="p-3 rounded-full bg-linear-to-tr from-brand-primary to-brand-secondary text-white font-semibold hover:opacity-90 disabled:opacity-50 transition-colors shrink-0 shadow-lg shadow-brand-primary/30 mb-0.5 mr-0.5"
                  aria-label={t('chat.send')}
                >
                  <Send size={18} fill="currentColor" className="ml-0.5" />
                </motion.button>
              ) : (
                <div className="flex items-center gap-1 group px-1 min-w-0 shrink-0 mb-0.5 mr-0.5">
                  <button
                    type="button"
                    onClick={() => setIsRecording(true)}
                    className="p-3 rounded-full text-white/60 hover:text-white hover:bg-white/10 transition-colors"
                    aria-label={t('chat.record_voice')}
                  >
                    <Mic size={22} strokeWidth={1.5} />
                  </button>
                </div>
              )}

              <button type="submit" className="hidden" />
            </form>
          )}
        </div>
      </div>

      {forwarding?.id && (
        <ForwardMessageSheet
          messageId={forwarding.id}
          currentProfileId={currentProfileId}
          fromConversationId={conversation?.id}
          onClose={() => setForwarding(null)}
        />
      )}

      <GifPicker
        isOpen={isGifPickerOpen}
        onClose={() => setIsGifPickerOpen(false)}
        onPick={handleGifSend}
      />

      {/* Modal deleted, options moved directly to dropdown menu */}
      {showChatDetails && conversation && !chatInfo.isGroup && (
        <ChatDetailsModal
          isOpen={showChatDetails}
          onClose={() => setShowChatDetails(false)}
          person={{
            username: chatInfo.username,
            name: chatInfo.name,
            avatar: chatInfo.avatar,
            thumbnailUrl: chatInfo.thumbnailUrl,
            standardUrl: chatInfo.standardUrl,
            unavailable: chatInfo.unavailable,
          }}
          isEncrypted={Boolean(chatInfo.otherProfileId)}
          onViewProfile={
            chatInfo.unavailable
              ? undefined
              : () => {
                  setShowChatDetails(false);
                  if (chatInfo.username) navigate(`/${chatInfo.username}`);
                }
          }
          onDeleteForMe={() => {
            setShowChatDetails(false);
            setPendingDelete('me');
          }}
          preferences={
            conversation
              ? {
                  conversationId: conversation.id,
                  mutedUntil: conversation.mutedUntil,
                  pinnedAt: conversation.pinnedAt,
                  canPin:
                    conversation.participants?.find(
                      (p: Participant) => p.profileId === currentProfileId,
                    )?.hasAccepted !== false,
                  onChange: updateOwnPreferences,
                }
              : undefined
          }
        />
      )}
      <ConfirmModal
        isOpen={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={deleteConversation}
        title={t(
          chatInfo.isGroup
            ? 'chat.group_details.leave_group'
            : 'chat.delete_confirm.me_title',
        )}
        message={t(
          chatInfo.isGroup
            ? 'chat.group_details.leave_confirm'
            : 'chat.delete_confirm.me_message',
        )}
        confirmText={t(
          chatInfo.isGroup
            ? 'chat.group_details.leave_group'
            : 'chat.delete_for_me',
        )}
        cancelText={t('chat.cancel')}
        isLoading={isDeletingConversation}
      />
      {showGroupDetails && conversation && (
        <GroupDetailsModal
          isOpen={showGroupDetails}
          conversation={conversation}
          onClose={() => setShowGroupDetails(false)}
          onUpdate={handleUpdateGroup}
          onRemoveParticipant={handleRemoveParticipant}
          onMakeAdmin={handleMakeAdmin}
          onLeaveGroup={requestLeaveGroup}
          onPreferencesChange={updateOwnPreferences}
        />
      )}
      {conversation?.isGroup && (
        <ChooseAdminSheet
          isOpen={showChooseAdmin}
          onClose={() => setShowChooseAdmin(false)}
          candidates={adminCandidates(conversation, currentProfileId)}
          onLeave={(successorId) => void handleLeaveGroup(successorId)}
          isLoading={isLeavingGroup}
        />
      )}
    </div>
  );
}
