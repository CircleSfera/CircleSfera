import { toast } from 'react-hot-toast';
import { io, type Socket } from 'socket.io-client';
import i18n from '../i18n';
import { useAuthStore } from '../stores/authStore';
import { useNotificationsStore } from '../stores/notificationsStore';
import { useSocketStore } from '../stores/socketStore';
import { logger } from '../utils/logger';
import { noticeLine } from '../utils/noticeSender';
import { signInPathFor } from '../utils/returnPath';
import { isLeftBehind } from '../utils/sharedSession';
import { renewSession } from './api';
import { chatApi } from './chat.service';
import { isSessionOver, msUntilRenewalDue } from './sessionFreshness';

interface SocketWithRetry extends Socket {
  _refreshRetryCount?: number;
}

const SOCKET_BASE_URL = import.meta.env.VITE_API_URL
  ? import.meta.env.VITE_API_URL.replace(/\/api\/v1\/?$/, '')
  : '';

// The session ran out: signed out, then to sign in and back to this page,
// as the 401 handler of the requests sends (api.ts), so the two sign-outs
// end on the same address.
function signOutToReturn() {
  void useAuthStore
    .getState()
    .logout(undefined, signInPathFor(window.location));
}

// How long a connection has to stay up to count as a good one.
const SETTLED_MS = 20_000;
const LONGEST_WAIT_MS = 60_000;

class RealtimeService {
  // Times in a row that the server closed the connection.
  private refusals = 0;
  private settled: ReturnType<typeof setTimeout> | undefined;
  private comingBack: ReturnType<typeof setTimeout> | undefined;
  private socket: SocketWithRetry | null = null;
  private visibilityHandler: (() => void) | null = null;

  public getSocket(): Socket | null {
    return this.socket;
  }

  public connect() {
    const { isAuthenticated } = useAuthStore.getState();

    if (!isAuthenticated) {
      logger.warn('Cannot connect to socket: Not authenticated');
      return;
    }

    if (this.socket) {
      if (!this.socket.connected) {
        this.socket.connect();
      }
      return;
    }

    this.socket = io(`${SOCKET_BASE_URL}/events`, {
      path: '/socket.io',
      withCredentials: true,
      transports: ['polling', 'websocket'],
      autoConnect: false,
      // This app shows notices from the app in a chat (someone became
      // admin); the server sends them only to apps that say so.
      auth: { features: ['chat-notices'] },
    });

    this.socket.on('connect', () => {
      logger.log('Socket connected:', this.socket!.id);
      clearTimeout(this.settled);
      this.settled = setTimeout(() => {
        this.refusals = 0;
      }, SETTLED_MS);
      useSocketStore.setState({ isConnected: true, socket: this.socket });
    });

    this.socket.on('disconnect', (reason) => {
      logger.log('Socket disconnected:', reason);
      clearTimeout(this.settled);
      useSocketStore.setState({ isConnected: false });
      // Any other loss is connected again by itself.
      if (reason === 'io server disconnect') this.comeBack();
    });

    // Chat Events
    this.socket.on('receiveMessage', async () => {
      try {
        const res = await chatApi.getUnreadCount();
        // Of the Profile in use in another tab, not of the one shown here.
        if (isLeftBehind()) return;
        useNotificationsStore.getState().setUnreadMessagesCount(res.data.count);
      } catch (err) {
        logger.error('Failed to update unread count', err);
      }
    });

    this.socket.on('messages_read', async () => {
      try {
        const res = await chatApi.getUnreadCount();
        if (isLeftBehind()) return;
        useNotificationsStore.getState().setUnreadMessagesCount(res.data.count);
      } catch (err) {
        logger.error('Failed to update unread count', err);
      }
    });

    this.socket.on(
      'user_typing',
      ({ profileId, userId, conversationId }: any) => {
        const typerId = profileId ?? userId;
        if (!typerId) return;
        useSocketStore.setState((state) => {
          const currentTyping = state.typingUsers[conversationId] || [];
          if (!currentTyping.includes(typerId)) {
            return {
              typingUsers: {
                ...state.typingUsers,
                [conversationId]: [...currentTyping, typerId],
              },
            };
          }
          return state;
        });
      },
    );

    this.socket.on(
      'user_stopped_typing',
      ({ profileId, userId, conversationId }: any) => {
        const typerId = profileId ?? userId;
        if (!typerId) return;
        useSocketStore.setState((state) => {
          const currentTyping = state.typingUsers[conversationId] || [];
          return {
            typingUsers: {
              ...state.typingUsers,
              [conversationId]: currentTyping.filter((id) => id !== typerId),
            },
          };
        });
      },
    );

    this.socket.on(
      'user_status',
      ({ profileId, userId, isOnline, lastSeenAt }: any) => {
        const statusId = profileId ?? userId;
        if (!statusId) return;
        useSocketStore.setState((state) => ({
          userStatuses: {
            ...state.userStatuses,
            [statusId]: { isOnline, lastSeenAt },
          },
        }));
      },
    );

    // Notification Events
    this.socket.on('notification', (notification) => {
      logger.log('Received notification:', notification);
      if (isLeftBehind()) return;
      useNotificationsStore.getState().addNotification(notification);

      toast.success(noticeLine(notification, i18n.t), {
        icon: '🔔',
        style: {
          borderRadius: '12px',
          background: '#1A1A1A',
          color: '#FFFFFF',
          border: '1px solid rgba(255, 255, 255, 0.1)',
        },
      });
    });

    this.socket.on('connect_error', async (err) => {
      const errorData = err as unknown as Record<string, unknown>;
      logger.error('Socket connection error detail:', {
        message: err.message,
        description: errorData.description,
        context: errorData.context,
        type: err.name,
      });

      const isAuthError =
        err.message === 'jwt expired' ||
        err.message === 'Unauthorized' ||
        err.message.includes('jwt') ||
        err.message === 'No token found' ||
        err.message.includes('csrf') ||
        err.message.includes('token');

      const socket = this.socket as SocketWithRetry;
      const retryCount = socket._refreshRetryCount || 0;
      if (isAuthError && retryCount < 3) {
        socket._refreshRetryCount = retryCount + 1;
        logger.log(
          `Socket auth/CSRF error (attempt ${retryCount + 1}) — attempting session refresh...`,
        );
        try {
          // The same renewal as the requests', never a second one beside it.
          await renewSession('/auth/refresh');
          logger.log('Socket: Session refresh successful, reconnecting...');
          setTimeout(
            () => {
              if (useSocketStore.getState().isConnected) return;
              this.socket!.connect();
            },
            500 + Math.random() * 500,
          );
        } catch (refreshErr) {
          logger.error('Socket: Session refresh failed', refreshErr);
          if (isSessionOver(refreshErr)) signOutToReturn();
          else this.comeBack();
        }
      } else if (isAuthError) {
        logger.error('Socket: Max refresh attempts reached. Logging out.');
        signOutToReturn();
      }
    });

    if (isAuthenticated) {
      this.socket.connect();
    }

    this.visibilityHandler = () => {
      if (document.visibilityState === 'visible') {
        if (
          useAuthStore.getState().isAuthenticated &&
          this.socket &&
          !this.socket.connected
        ) {
          logger.log('Socket: App became visible, forcing reconnection...');
          this.socket.connect();
        }
      }
    };
    document.addEventListener('visibilitychange', this.visibilityHandler);
    useSocketStore.setState({ socket: this.socket });
  }

  /**
   * The server closed the connection, as it does with one whose session ran
   * out, which it finds only once connected. After a wait, longer each time,
   * the session is renewed and the connection opened again; if the session is
   * over, the person signs in again. The first wait lets a sign-out that is
   * on its way go first.
   */
  private comeBack() {
    const { socket } = this;
    const isOver = () => !socket || this.socket !== socket || socket.connected;
    this.refusals += 1;
    // Closed again with a session just renewed: that was not the reason, so
    // it is renewed only when it is due.
    const renew =
      this.refusals === 1 || msUntilRenewalDue('/auth/refresh') === 0;
    const wait = Math.min(1_000 * 2 ** (this.refusals - 1), LONGEST_WAIT_MS);
    clearTimeout(this.comingBack);
    this.comingBack = setTimeout(
      async () => {
        if (isOver()) return;
        try {
          if (renew) await renewSession('/auth/refresh');
        } catch (error) {
          if (isOver()) return;
          logger.error('Socket: Session refresh failed', error);
          if (isSessionOver(error)) {
            signOutToReturn();
            return;
          }
        }
        if (!isOver()) socket?.connect();
      },
      wait * (0.5 + Math.random() / 2),
    );
  }

  /** Connects again, as whoever the session is of now. */
  public startOver() {
    this.socket?.disconnect();
    this.socket?.connect();
  }

  public disconnect() {
    clearTimeout(this.settled);
    clearTimeout(this.comingBack);
    this.refusals = 0;
    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
      useSocketStore.setState({
        socket: null,
        isConnected: false,
        typingUsers: {},
        userStatuses: {},
      });
    }
    if (this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }
  }

  public startTyping(conversationId: string, recipientId: string) {
    this.socket?.emit('typing_start', { conversationId, recipientId });
  }

  public stopTyping(conversationId: string, recipientId: string) {
    this.socket?.emit('typing_stop', { conversationId, recipientId });
  }

  public markRead(conversationId: string, recipientId?: string) {
    this.socket?.emit('mark_read', { conversationId, recipientId });
  }
}

export const realtimeService = new RealtimeService();
