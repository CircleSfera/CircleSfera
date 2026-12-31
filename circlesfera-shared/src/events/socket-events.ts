import type { LiveGuestStatus } from '../enums/live-guests.js';
import type { LiveChatMessage } from './live-chat.js';

/**
 * The realtime events between the server and the apps, by name, with what
 * each carries. Both sides take their types from here, so an event sent under
 * another name or with another shape does not compile on either.
 *
 * Apps already installed keep the names and shapes they were built with: a
 * change here has to be one they can live with.
 */

/**
 * What the server is sure of in a chat message. Each side adds what it knows
 * of the rest: the row it writes, or the message the app shows.
 */
export interface SocketChatMessage {
  id: string;
  conversationId: string;
}

/** What the server is sure of in a group that changed. */
export interface SocketConversation {
  id: string;
}

/** What the server is sure of in a notification. */
export interface SocketNotification {
  id: string;
  type: string;
  content: string;
}

/** Who of the two in a chat did something, and in which chat. */
export interface SocketChatPresence {
  profileId: string;
  conversationId: string;
}

export type CallKind = 'audio' | 'video';

/** Who calls, as the other person's screen shows them while it rings. */
export interface CallPerson {
  id: string;
  profile: {
    username: string;
    fullName?: string;
    avatar?: string | null;
  };
}

/** What lets a device take a call up again after its connection is lost. */
export interface CallPass {
  callId: string;
  pass: string;
}

export interface CallInviteAnswer {
  pass?: CallPass;
}

export interface CallResumeAnswer {
  ok: boolean;
}

/** A guest of a live, with their place in it. */
export interface LiveGuestView {
  profileId: string;
  username: string;
  avatar?: string | null;
  status: LiveGuestStatus;
}

export interface LiveGuestInvite {
  streamId: string;
  streamTitle?: string | null;
  host: { id?: string; username?: string; avatar?: string | null };
  /** Whether the live is being recorded, so the guest knows before joining. */
  recorded?: boolean;
}

export interface LivePinnedComment {
  commentId: string;
  message: string;
  username: string;
  avatar?: string | null;
  pinnedAt?: string;
}

export interface LiveQuestion {
  id: string;
  question: string;
  username: string;
  avatar?: string | null;
  createdAt?: string;
}

export interface LiveReaction {
  profileId: string;
  reaction: string;
}

export interface LiveRef {
  streamId: string;
}

/** What the server tells the apps. */
export interface ServerToClientEvents<
  TMessage extends SocketChatMessage = SocketChatMessage,
  TConversation extends SocketConversation = SocketConversation,
  TNotification extends SocketNotification = SocketNotification,
> {
  // The person and those they follow.
  user_status: (status: {
    profileId: string;
    isOnline: boolean;
    lastSeenAt?: string;
  }) => void;
  notification: (notification: TNotification) => void;
  /** The session is over; the connection is closed right after. */
  session_terminated: (end: { reason: string }) => void;

  // Chats.
  receiveMessage: (message: TMessage) => void;
  /** The message without its reactions, its quote or what it shares. */
  message_edited: (message: TMessage) => void;
  message_deleted: (deleted: {
    messageId: string;
    conversationId?: string;
  }) => void;
  message_reaction: (reaction: {
    id: string;
    messageId: string;
    profileId: string;
    reaction: string;
  }) => void;
  messages_read: (read: {
    conversationId: string;
    profileId: string;
    readAt: string;
  }) => void;
  user_typing: (typing: SocketChatPresence) => void;
  user_stopped_typing: (typing: SocketChatPresence) => void;
  /** The group, without its messages nor the reader's own mute and pin. */
  conversation_updated: (conversation: TConversation) => void;
  conversationDeleted: (deleted: { conversationId: string }) => void;

  // Calls.
  'call:incoming': (call: {
    callId?: string;
    caller: CallPerson;
    type: CallKind;
    signalData: null;
  }) => void;
  'call:accepted': (answer: { receiverId: string; pass?: CallPass }) => void;
  'call:declined': () => void;
  'call:ended': () => void;
  'call:peer_resumed': () => void;
  /** As the other device sent it: the server only passes it on. */
  'call:signal': (relayed: { fromId: string; signal: unknown }) => void;

  // Lives.
  'live:viewer_count_update': (
    count: LiveRef & { viewerCount: number },
  ) => void;
  'live:chat_message': (comment: LiveChatMessage) => void;
  'live:comment_pinned': (comment: LivePinnedComment) => void;
  'live:comment_unpinned': (live: LiveRef) => void;
  'live:comment_deleted': (deleted: { commentId: string }) => void;
  'live:heart_received': (heart: LiveReaction) => void;
  'live:reaction_received': (reaction: LiveReaction) => void;
  'live:question_asked': (question: LiveQuestion) => void;
  'live:question_highlighted': (question: LiveQuestion) => void;
  'live:question_cleared': () => void;
  'live:guest_invite': (invite: LiveGuestInvite) => void;
  'live:guest_invite_withdrawn': (live: LiveRef) => void;
  /** To the host alone: everyone with a place, the invited ones too. */
  'live:guest_invites': (list: LiveRef & { guests: LiveGuestView[] }) => void;
  /** To everyone in the live: who is on air. */
  'live:guests_changed': (list: LiveRef & { guests: LiveGuestView[] }) => void;
  'live:guest_removed': (live: LiveRef) => void;
  'live:unavailable': (live: LiveRef) => void;

  // Kept for the apps still installed that know one co-host only.
  'live:cohost_invite': (invite: LiveGuestInvite) => void;
  'live:cohost_joined': (coHost: {
    coHostId: string;
    coHostUsername?: string;
  }) => void;
  'live:cohost_left': (coHost: { coHostId: string }) => void;
  'live:cohost_removed': (live: LiveRef) => void;
}

/** What the apps tell the server, and what it answers when it does. */
export interface ClientToServerEvents {
  typing_start: (typing: {
    conversationId: string;
    recipientId: string;
  }) => void;
  typing_stop: (typing: {
    conversationId: string;
    recipientId: string;
  }) => void;
  mark_read: (read: { conversationId: string; recipientId: string }) => void;
  send_reaction: (reaction: {
    messageId: string;
    conversationId: string;
    reaction: string;
  }) => void;

  'call:invite': (
    call: { recipientId: string; type: CallKind },
    answer: (answer: CallInviteAnswer) => void,
  ) => void;
  'call:accept': (
    call: { callerId: string; answerId?: string },
    answer: (answer: CallInviteAnswer) => void,
  ) => void;
  'call:resume': (
    pass: CallPass,
    answer: (answer: CallResumeAnswer) => void,
  ) => void;
  'call:decline': (call: { callerId: string }) => void;
  'call:signal': (relayed: { targetId: string; signal: unknown }) => void;
  'call:hangup': (call: { targetId: string } & Partial<CallPass>) => void;

  'live:join': (live: LiveRef) => void;
  'live:leave': (live: LiveRef) => void;
  'live:chat': (comment: LiveRef & { message: string }) => void;
  'live:heart': (heart: LiveRef & { reaction?: string }) => void;
  'live:send_reaction': (reaction: LiveRef & { reaction?: string }) => void;
  'live:pin_comment': (
    comment: LiveRef & Omit<LivePinnedComment, 'pinnedAt'>,
  ) => void;
  'live:unpin_comment': (live: LiveRef) => void;
  'live:delete_comment': (comment: LiveRef & { commentId: string }) => void;
  'live:ask_question': (
    question: LiveRef & {
      question: string;
      username?: string;
      avatar?: string | null;
    },
  ) => void;
  'live:highlight_question': (
    question: LiveRef & {
      questionId: string;
      question: string;
      username: string;
      avatar?: string | null;
    },
  ) => void;
  'live:clear_question': (live: LiveRef) => void;
}

/** What an app sends with one of its events. */
export type ClientEventPayload<E extends keyof ClientToServerEvents> =
  Parameters<ClientToServerEvents[E]>[0];
