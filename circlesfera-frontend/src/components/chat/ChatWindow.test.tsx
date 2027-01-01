import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { i18n as I18nInstance } from 'i18next';
import { createElement, type ReactNode } from 'react';
import { toast } from 'react-hot-toast';
import { Link, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatApi, uploadApi } from '../../services/index';
import { useAuthStore } from '../../stores/authStore';
import { useUnsentMessagesStore } from '../../stores/unsentMessagesStore';
import { renderWithProviders } from '../../test/test-utils';
import type { Message } from '../../types';
import { pickNativeImage } from '../../utils/nativeFilePicker';
import { useTabLeftBehind } from '../../utils/sharedSession';
import ChatWindow from './ChatWindow';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

vi.mock('../../services/index', () => ({
  apiClient: { post: vi.fn() },
  uploadApi: { upload: vi.fn() },
  chatApi: {
    getMessages: vi.fn(),
    getConversation: vi.fn(),
    markAsRead: vi.fn(),
    sendMessage: vi.fn(),
    editMessage: vi.fn(),
    deleteMessage: vi.fn(),
    acceptRequest: vi.fn(),
    declineRequest: vi.fn(),
    deleteConversation: vi.fn(),
    updateGroup: vi.fn(),
    removeParticipant: vi.fn(),
    leaveGroup: vi.fn(),
    makeAdmin: vi.fn(),
  },
}));

vi.mock('react-hot-toast', () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

vi.mock('../../utils/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../utils/nativeFilePicker', () => ({
  pickNativeImage: vi.fn(),
}));

// Render every row: jsdom has no layout for the virtualizer to measure.
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        start: index * 80,
        key: index,
      })),
    getTotalSize: () => count * 80,
    measureElement: () => {},
    scrollToIndex: () => {},
  }),
}));

/** jsdom cannot run the animations; render the elements without motion. */
vi.mock('framer-motion', () => {
  const pass =
    (tag: 'button' | 'div') =>
    ({
      children,
      animate: _animate,
      initial: _initial,
      exit: _exit,
      transition: _transition,
      whileHover: _whileHover,
      whileTap: _whileTap,
      ...props
    }: Record<string, unknown> & { children?: ReactNode }) =>
      createElement(tag, props, children);
  return {
    motion: { button: pass('button'), div: pass('div') },
    AnimatePresence: ({ children }: { children: ReactNode }) => children,
  };
});

vi.mock('../UserAvatar', () => ({ default: () => null }));

// The bubble has its own tests; this one shows the message and exposes the
// actions the window handles.
vi.mock('./MessageBubble', () => ({
  default: ({
    msg,
    isMe,
    isRead,
    onReply,
    onReact,
    onEdit,
    onDelete,
  }: {
    msg: Message;
    isMe: boolean;
    isRead?: boolean;
    onReply: (msg: Message) => void;
    onReact: (id: string, emoji: string) => void;
    onEdit: (msg: Message, text: string) => void;
    onDelete: (id: string) => void;
  }) => (
    <div data-testid={`message-${msg.id}`} data-mine={isMe} data-read={isRead}>
      <span>{msg.isDeleted ? 'deleted message' : msg.content}</span>
      {msg.url && <img src={msg.url} alt={`of ${msg.id}`} />}
      {msg.replyTo && <q>{msg.replyTo.content}</q>}
      <span data-testid={`reactions-${msg.id}`}>
        {(msg.reactions ?? [])
          .map((r) => `${r.profileId}:${r.reaction}`)
          .join(',')}
      </span>
      <button type="button" onClick={() => onReply(msg)}>
        reply {msg.id}
      </button>
      <button type="button" onClick={() => onReact(msg.id!, '🔥')}>
        react {msg.id}
      </button>
      <button type="button" onClick={() => onEdit(msg, msg.content)}>
        edit {msg.id}
      </button>
      <button type="button" onClick={() => onDelete(msg.id!)}>
        delete {msg.id}
      </button>
    </div>
  ),
}));

vi.mock('../audio/VoiceRecorder', () => ({
  VoiceRecorder: ({
    onSendVoice,
    onCancel,
  }: {
    onSendVoice: (data: {
      voiceUrl: string;
      voiceDuration: number;
      voiceWaveform: number[];
    }) => void;
    onCancel: () => void;
  }) => (
    <div>
      <button
        type="button"
        onClick={() =>
          onSendVoice({
            voiceUrl: 'https://cdn.test/voice.webm',
            voiceDuration: 3,
            voiceWaveform: [1, 2],
          })
        }
      >
        send recorded voice
      </button>
      <button type="button" onClick={onCancel}>
        cancel recording
      </button>
    </div>
  ),
}));

const gifsStatus = vi.hoisted(() => vi.fn());
vi.mock('../../services/gifs.service', () => ({
  gifsApi: { status: gifsStatus },
}));

const PICKED_GIF = {
  id: 'abc123',
  title: 'Party',
  url: 'https://media.giphy.com/media/abc123/200.webp',
  width: 200,
  height: 150,
};
vi.mock('./GifPicker', () => ({
  GifPicker: ({
    isOpen,
    onPick,
    onClose,
  }: {
    isOpen: boolean;
    onPick: (gif: typeof PICKED_GIF) => void;
    onClose: () => void;
  }) =>
    isOpen ? (
      <div data-testid="gif-picker">
        <button type="button" onClick={() => onPick(PICKED_GIF)}>
          pick a gif
        </button>
        <button type="button" onClick={onClose}>
          close gifs
        </button>
      </div>
    ) : null,
}));

vi.mock('./GroupDetailsModal', () => ({
  default: ({
    onClose,
    onUpdate,
    onRemoveParticipant,
    onMakeAdmin,
    onLeaveGroup,
  }: {
    onClose: () => void;
    onUpdate: (data: { name?: string }) => void;
    onRemoveParticipant: (id: string) => void;
    onMakeAdmin: (id: string) => void;
    onLeaveGroup: () => void;
  }) => (
    <div data-testid="group-details">
      <button type="button" onClick={() => onMakeAdmin('p3')}>
        make leo admin
      </button>
      <button type="button" onClick={() => onUpdate({ name: 'Renamed' })}>
        rename group
      </button>
      <button type="button" onClick={() => onRemoveParticipant('p3')}>
        remove member
      </button>
      <button type="button" onClick={onLeaveGroup}>
        leave group
      </button>
      <button type="button" onClick={onClose}>
        close details
      </button>
    </div>
  ),
}));

type Handler = (payload: unknown) => void;
const handlers = new Map<string, Handler>();
const socket = {
  on: (event: string, fn: Handler) => handlers.set(event, fn),
  off: (event: string) => handlers.delete(event),
  emit: vi.fn(),
};
const socketState = {
  socket: socket as typeof socket | null,
  typingUsers: {} as Record<string, string[]>,
  userStatuses: {} as Record<
    string,
    { isOnline: boolean; lastSeenAt?: string }
  >,
  startTyping: vi.fn(),
  stopTyping: vi.fn(),
  markRead: vi.fn(),
};
vi.mock('../../stores/socketStore', () => ({
  useSocketStore: () => socketState,
}));

const initiateCall = vi.fn();
vi.mock('../../stores/useCallStore', () => ({
  useCallStore: { getState: () => ({ initiateCall }) },
}));

const ME = { id: 'me', username: 'me', fullName: 'Me' };
const ANA = {
  id: 'p2',
  username: 'ana',
  fullName: 'Ana Ruiz',
  avatar: 'ana.jpg',
};

const directConversation = (overrides: Record<string, unknown> = {}) => ({
  id: 'c1',
  name: null,
  isGroup: false,
  participants: [
    { id: 'cp1', profileId: 'me', profile: ME, hasAccepted: true },
    { id: 'cp2', profileId: 'p2', profile: ANA, hasAccepted: true },
  ],
  ...overrides,
});

const groupConversation = () => ({
  id: 'c1',
  name: 'Trip',
  isGroup: true,
  participants: [
    { id: 'cp1', profileId: 'me', profile: ME, hasAccepted: true },
    { id: 'cp2', profileId: 'p2', profile: ANA, hasAccepted: true },
    {
      id: 'cp3',
      profileId: 'p3',
      profile: { id: 'p3', username: 'leo' },
      hasAccepted: true,
    },
  ],
});

const message = (id: string, senderId: string, content: string) => ({
  id,
  conversationId: 'c1',
  senderId,
  content,
  createdAt: '2026-10-01T10:00:00.000Z',
  updatedAt: '2026-10-01T10:00:00.000Z',
  reactions: [],
});

const HISTORY = [message('m1', 'p2', 'hola'), message('m2', 'me', 'qué tal')];

function renderChat(entry = '/direct/t/c1') {
  return renderWithProviders(
    <Routes>
      <Route path="/direct/t/:id" element={<ChatWindow />} />
    </Routes>,
    { routerProps: { initialEntries: [entry] } },
  );
}

async function renderLoadedChat(entry?: string) {
  const view = renderChat(entry);
  await screen.findByText('hola');
  return view.i18n as I18nInstance;
}

function typeMessage(i18n: I18nInstance, text: string) {
  fireEvent.change(screen.getByPlaceholderText(i18n.t('chat.type_message')), {
    target: { value: text },
  });
}

function send(i18n: I18nInstance) {
  fireEvent.click(screen.getByRole('button', { name: i18n.t('chat.send') }));
}

function emit(event: string, payload: unknown) {
  act(() => handlers.get(event)?.(payload));
}

describe('ChatWindow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    handlers.clear();
    socketState.socket = socket;
    socketState.typingUsers = {};
    socketState.userStatuses = {};
    Element.prototype.scrollTo = vi.fn();
    useAuthStore.setState({ profile: ME as never });
    useUnsentMessagesStore.setState({ messages: {} });
    vi.mocked(chatApi.getMessages).mockResolvedValue({
      data: HISTORY,
    } as never);
    vi.mocked(chatApi.getConversation).mockResolvedValue({
      data: directConversation(),
    } as never);
    vi.mocked(chatApi.markAsRead).mockResolvedValue({} as never);
    vi.mocked(chatApi.sendMessage).mockImplementation(
      async (data) =>
        ({
          data: { ...message('sent-1', 'me', data.content), ...data },
        }) as never,
    );
    vi.mocked(pickNativeImage).mockResolvedValue(false);
    gifsStatus.mockResolvedValue({ data: { available: true } });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('opening a conversation', () => {
    it('shows the history, the other person and marks the conversation as read', async () => {
      const view = renderChat();

      expect(
        screen.getByText(view.i18n!.t('chat.loading_history')),
      ).toBeInTheDocument();
      expect(await screen.findByText('hola')).toBeInTheDocument();
      expect(screen.getByText('qué tal')).toBeInTheDocument();
      expect(screen.getByTestId('message-m1')).toHaveAttribute(
        'data-mine',
        'false',
      );
      expect(screen.getByTestId('message-m2')).toHaveAttribute(
        'data-mine',
        'true',
      );
      expect(await screen.findByText('Ana Ruiz')).toBeInTheDocument();
      expect(screen.getByText('@ana')).toBeInTheDocument();
      await waitFor(() =>
        expect(chatApi.markAsRead).toHaveBeenCalledWith('c1'),
      );
      expect(socketState.markRead).toHaveBeenCalledWith('c1', 'p2');
    });

    it('says nothing was read while the tab is left behind, and catches up after', async () => {
      const i18n = await renderLoadedChat();
      await waitFor(() => expect(chatApi.markAsRead).toHaveBeenCalled());
      typeMessage(i18n, 'a medias');
      vi.mocked(chatApi.markAsRead).mockClear();
      socketState.markRead.mockClear();

      act(() =>
        useTabLeftBehind.setState({
          now: { signedIn: true, username: 'dos', before: 'me' },
        }),
      );
      emit('receiveMessage', message('m3', 'p2', 'llega'));
      expect(chatApi.markAsRead).not.toHaveBeenCalled();
      expect(socketState.markRead).not.toHaveBeenCalled();

      vi.mocked(chatApi.getMessages).mockResolvedValue({
        data: [
          ...HISTORY,
          message('m3', 'p2', 'llega'),
          message('m4', 'p2', 'se perdió'),
        ],
      } as never);
      act(() => useTabLeftBehind.setState({ now: null }));
      expect(await screen.findByText('se perdió')).toBeInTheDocument();
      expect(chatApi.markAsRead).toHaveBeenCalledWith('c1');
      expect(socketState.markRead).toHaveBeenCalledWith('c1', 'p2');
      expect(screen.getByDisplayValue('a medias')).toBeInTheDocument();
    });

    it('stays as it was when it cannot catch up', async () => {
      await renderLoadedChat();
      vi.mocked(chatApi.getMessages).mockRejectedValue(new Error('down'));
      act(() =>
        useTabLeftBehind.setState({
          now: { signedIn: true, username: 'dos', before: 'uno' },
        }),
      );
      act(() => useTabLeftBehind.setState({ now: null }));
      await waitFor(() => expect(chatApi.getMessages).toHaveBeenCalledTimes(2));
      expect(screen.getByText('hola')).toBeInTheDocument();
    });

    it('invites to say hello when there are no messages', async () => {
      vi.mocked(chatApi.getMessages).mockResolvedValue({ data: [] } as never);
      const { i18n } = renderChat();

      expect(
        await screen.findByText(i18n!.t('chat.say_hello')),
      ).toBeInTheDocument();
    });

    it('still opens when the history or the conversation cannot be loaded', async () => {
      vi.mocked(chatApi.getMessages).mockRejectedValue(new Error('down'));
      vi.mocked(chatApi.getConversation).mockRejectedValue(new Error('down'));
      const { i18n } = renderChat();

      expect(
        await screen.findByText(i18n!.t('chat.say_hello')),
      ).toBeInTheDocument();
      expect(chatApi.markAsRead).not.toHaveBeenCalled();
    });

    it('opens the details from the header, and the profile from the details', async () => {
      const i18n = await renderLoadedChat();

      fireEvent.click(await screen.findByText('Ana Ruiz'));

      // The conversation stays: the header no longer leaves for the profile.
      expect(mockNavigate).not.toHaveBeenCalled();
      const details = await screen.findByRole('dialog', {
        name: i18n.t('chat.details.title'),
      });

      fireEvent.click(
        within(details).getByRole('button', {
          name: i18n.t('chat.details.view_profile'),
        }),
      );
      expect(mockNavigate).toHaveBeenCalledWith('/ana');
    });

    it('with someone in a block, reads as before but names them unavailable, with no calls and no composer', async () => {
      vi.mocked(chatApi.getConversation).mockResolvedValue({
        data: directConversation({
          participants: [
            { id: 'cp1', profileId: 'me', profile: ME, hasAccepted: true },
            {
              id: 'cp2',
              profileId: 'p2',
              profile: {
                id: 'p2',
                username: null,
                avatar: null,
                fullName: null,
                unavailable: true,
              },
              hasAccepted: true,
            },
          ],
        }),
      } as never);
      const i18n = await renderLoadedChat();

      expect(
        await screen.findAllByText(i18n.t('chat.unavailable_user')),
      ).not.toHaveLength(0);
      expect(screen.queryByText('Ana Ruiz')).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: i18n.t('chat.audio_call') }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByPlaceholderText(i18n.t('chat.type_message')),
      ).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent(
        i18n.t('chat.cannot_write_blocked'),
      );
      // The history stays.
      expect(screen.getByText('hola')).toBeInTheDocument();
    });

    it('with someone in a block, shows no presence and no way to their profile', async () => {
      socketState.userStatuses = { p2: { isOnline: true } } as never;
      vi.mocked(chatApi.getConversation).mockResolvedValue({
        data: directConversation({
          participants: [
            { id: 'cp1', profileId: 'me', profile: ME, hasAccepted: true },
            {
              id: 'cp2',
              profileId: 'p2',
              profile: {
                id: 'p2',
                username: null,
                avatar: null,
                fullName: null,
                unavailable: true,
              },
              hasAccepted: true,
            },
          ],
        }),
      } as never);
      const i18n = await renderLoadedChat();
      const header = await screen.findAllByText(
        i18n.t('chat.unavailable_user'),
      );

      expect(
        screen.queryByText(i18n.t('chat.active_now')),
      ).not.toBeInTheDocument();

      fireEvent.click(header[0]);
      const details = await screen.findByRole('dialog', {
        name: i18n.t('chat.details.title'),
      });
      expect(
        within(details).queryByRole('button', {
          name: i18n.t('chat.details.view_profile'),
        }),
      ).not.toBeInTheDocument();
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('marks my messages as read up to what the other person has read', async () => {
      vi.mocked(chatApi.getConversation).mockResolvedValue({
        data: directConversation({
          participants: [
            { id: 'cp1', profileId: 'me', profile: ME, hasAccepted: true },
            {
              id: 'cp2',
              profileId: 'p2',
              profile: ANA,
              hasAccepted: true,
              lastReadAt: '2026-09-30T00:00:00.000Z',
            },
          ],
        }),
      } as never);
      await renderLoadedChat();
      await screen.findByText('Ana Ruiz');

      expect(screen.getByTestId('message-m2')).toHaveAttribute(
        'data-read',
        'false',
      );

      emit('messages_read', {
        conversationId: 'c1',
        profileId: 'p2',
        readAt: '2026-10-02T00:00:00.000Z',
      });

      expect(screen.getByTestId('message-m2')).toHaveAttribute(
        'data-read',
        'true',
      );
    });
  });

  describe('presence', () => {
    it('says when the other person is online', async () => {
      socketState.userStatuses = { p2: { isOnline: true } };
      const i18n = await renderLoadedChat();

      expect(
        await screen.findByText(i18n.t('chat.active_now')),
      ).toBeInTheDocument();
    });

    it.each([
      [5 * 60_000, 'chat.active_mins_ago', { mins: 5 }],
      [3 * 3_600_000, 'chat.active_hours_ago', { hours: 3 }],
      [3 * 86_400_000, 'chat.active_recently', {}],
    ])(
      'says how long ago the other person was last seen (%i ms)',
      async (ago, key, values) => {
        socketState.userStatuses = {
          p2: {
            isOnline: false,
            lastSeenAt: new Date(Date.now() - ago - 1000).toISOString(),
          },
        };
        const i18n = await renderLoadedChat();

        expect(
          await screen.findByText(i18n.t(key, values)),
        ).toBeInTheDocument();
      },
    );

    it('shows that the other person is typing', async () => {
      socketState.typingUsers = { c1: ['p2', 'me'] };
      const i18n = await renderLoadedChat();

      expect(
        await screen.findByText(i18n.t('chat.typing')),
      ).toBeInTheDocument();
    });

    it('tells the other person while I type and when I stop', async () => {
      const i18n = await renderLoadedChat();
      await screen.findByText('Ana Ruiz');
      vi.useFakeTimers();

      typeMessage(i18n, 'h');
      typeMessage(i18n, 'ho');

      expect(socketState.startTyping).toHaveBeenCalledTimes(1);
      expect(socketState.startTyping).toHaveBeenCalledWith('c1', 'p2');
      expect(socketState.stopTyping).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(2000);
      });

      expect(socketState.stopTyping).toHaveBeenCalledWith('c1', 'p2');
    });

    it('says that I stopped after a single key, once', async () => {
      const i18n = await renderLoadedChat();
      await screen.findByText('Ana Ruiz');
      vi.useFakeTimers();

      typeMessage(i18n, 'h');
      act(() => {
        vi.advanceTimersByTime(2000);
      });

      expect(socketState.stopTyping).toHaveBeenCalledTimes(1);
    });
  });

  describe('sending a text message', () => {
    it('shows the message at once, sends it and clears the box', async () => {
      const i18n = await renderLoadedChat();
      await screen.findByText('Ana Ruiz');

      typeMessage(i18n, 'nuevo mensaje');
      send(i18n);

      expect(screen.getByText('nuevo mensaje')).toBeInTheDocument();
      expect(
        screen.getByPlaceholderText(i18n.t('chat.type_message')),
      ).toHaveValue('');
      await waitFor(() =>
        expect(chatApi.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            conversationId: 'c1',
            content: 'nuevo mensaje',
            tempId: expect.any(String),
          }),
        ),
      );
      expect(await screen.findByTestId('message-sent-1')).toBeInTheDocument();
      expect(screen.getAllByText('nuevo mensaje')).toHaveLength(1);
      expect(socketState.stopTyping).toHaveBeenCalledWith('c1', 'p2');
    });

    it('sends with Enter and keeps writing with Shift+Enter', async () => {
      const i18n = await renderLoadedChat();
      const box = screen.getByPlaceholderText(i18n.t('chat.type_message'));
      typeMessage(i18n, 'con enter');

      fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
      expect(chatApi.sendMessage).not.toHaveBeenCalled();

      fireEvent.keyDown(box, { key: 'Enter' });
      await waitFor(() =>
        expect(chatApi.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({ content: 'con enter' }),
        ),
      );
    });

    it('does not send an empty message', async () => {
      const i18n = await renderLoadedChat();
      const box = screen.getByPlaceholderText(i18n.t('chat.type_message'));

      typeMessage(i18n, '   ');
      fireEvent.keyDown(box, { key: 'Enter' });
      fireEvent.submit(box.closest('form')!);

      expect(chatApi.sendMessage).not.toHaveBeenCalled();
    });

    it('gives the text back and says so when the message cannot be sent', async () => {
      vi.mocked(chatApi.sendMessage).mockRejectedValue(new Error('down'));
      const i18n = await renderLoadedChat();

      typeMessage(i18n, 'no llega');
      send(i18n);

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(i18n.t('chat.send_error')),
      );
      expect(
        screen.getByPlaceholderText(i18n.t('chat.type_message')),
      ).toHaveValue('no llega');
      expect(screen.getAllByTestId(/^message-/)).toHaveLength(2);
    });
  });

  describe('going from one chat to another', () => {
    const box = (i18n: I18nInstance) =>
      screen.getByPlaceholderText(i18n.t('chat.type_message'));

    async function renderTwoChats() {
      vi.mocked(chatApi.getMessages).mockImplementation(((id: string) =>
        Promise.resolve({
          data:
            id === 'c1'
              ? HISTORY
              : [{ ...message('m9', 'p2', 'otro chat'), conversationId: id }],
        })) as never);
      const view = renderWithProviders(
        <>
          <Link to="/direct/t/c2">next chat</Link>
          <Link to="/direct/t/c1">first chat</Link>
          <Routes>
            <Route path="/direct/t/:id" element={<ChatWindow />} />
          </Routes>
        </>,
        { routerProps: { initialEntries: ['/direct/t/c1'] } },
      );
      await screen.findByText('hola');
      return view.i18n as I18nInstance;
    }

    async function openNextChat() {
      fireEvent.click(screen.getByText('next chat'));
      await screen.findByText('otro chat');
    }

    async function comeBack() {
      fireEvent.click(screen.getByText('first chat'));
      await screen.findByText('hola');
    }

    it('finds what was being written on coming back, each text in its chat', async () => {
      const i18n = await renderTwoChats();
      typeMessage(i18n, 'a medias');
      await openNextChat();
      typeMessage(i18n, 'otra cosa');

      await comeBack();
      expect(box(i18n)).toHaveValue('a medias');
      await openNextChat();
      expect(box(i18n)).toHaveValue('otra cosa');
    });

    it('still answers the same message on coming back', async () => {
      const i18n = await renderTwoChats();
      fireEvent.click(screen.getByRole('button', { name: 'reply m1' }));
      typeMessage(i18n, 'a medias');
      await openNextChat();
      await comeBack();

      send(i18n);
      await waitFor(() =>
        expect(chatApi.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({ content: 'a medias', replyToId: 'm1' }),
        ),
      );
    });

    it('does not put what could not be sent under an answer chosen on coming back', async () => {
      let refuse: (error: Error) => void = () => {};
      vi.mocked(chatApi.sendMessage).mockReturnValueOnce(
        new Promise((_, reject) => {
          refuse = reject;
        }) as never,
      );
      const i18n = await renderTwoChats();
      typeMessage(i18n, 'no llegó');
      send(i18n);
      await openNextChat();
      await comeBack();
      fireEvent.click(screen.getByRole('button', { name: 'reply m1' }));
      await act(async () => refuse(new Error('down')));

      expect(box(i18n)).toHaveValue('');
    });

    it('finds nothing of what was sent', async () => {
      const i18n = await renderTwoChats();
      typeMessage(i18n, 'enviado');
      send(i18n);
      await openNextChat();
      await comeBack();
      expect(box(i18n)).toHaveValue('');
    });

    it('shows nobody else what one Profile was writing', async () => {
      const i18n = await renderTwoChats();
      typeMessage(i18n, 'solo mío');
      await openNextChat();
      act(() => useAuthStore.setState({ profile: ANA as never }));
      await comeBack();
      expect(box(i18n)).toHaveValue('');
    });

    it('finds the message that could not be sent after leaving the chat', async () => {
      let refuse: (error: Error) => void = () => {};
      vi.mocked(chatApi.sendMessage).mockReturnValueOnce(
        new Promise((_, reject) => {
          refuse = reject;
        }) as never,
      );
      const i18n = await renderTwoChats();
      typeMessage(i18n, 'no llegó');
      send(i18n);
      await openNextChat();
      await act(async () => refuse(new Error('down')));
      expect(box(i18n)).toHaveValue('');

      await comeBack();
      expect(box(i18n)).toHaveValue('no llegó');
    });

    it('leaves in its chat what was being written and answered', async () => {
      const i18n = await renderTwoChats();
      fireEvent.click(screen.getByRole('button', { name: 'reply m1' }));
      typeMessage(i18n, 'solo para este');

      await openNextChat();

      expect(box(i18n)).toHaveValue('');
      typeMessage(i18n, 'buenas');
      send(i18n);
      await waitFor(() =>
        expect(chatApi.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            conversationId: 'c2',
            content: 'buenas',
            replyToId: undefined,
          }),
        ),
      );
    });

    it('a change refused once another chat is open does not go to that one', async () => {
      let refuse: (error: Error) => void = () => {};
      vi.mocked(chatApi.editMessage).mockReturnValueOnce(
        new Promise((_, reject) => {
          refuse = reject;
        }) as never,
      );
      const i18n = await renderTwoChats();
      fireEvent.click(screen.getByRole('button', { name: 'edit m2' }));
      typeMessage(i18n, 'cambiado');
      send(i18n);

      await openNextChat();
      await act(async () => refuse(new Error('down')));

      expect(toast.error).toHaveBeenCalledWith(i18n.t('chat.send_error'));
      expect(box(i18n)).toHaveValue('');
      expect(screen.queryByText(i18n.t('chat.editing_message'))).toBeNull();
    });

    it('a message sent once another chat is open does not show in that one', async () => {
      let answer: (value: unknown) => void = () => {};
      vi.mocked(chatApi.sendMessage).mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }) as never,
      );
      const i18n = await renderTwoChats();
      typeMessage(i18n, 'del primero');
      send(i18n);

      await openNextChat();
      await act(async () =>
        answer({ data: message('m3', 'me', 'del primero') }),
      );

      expect(screen.queryByText('del primero')).toBeNull();
    });
  });

  describe('replying, editing and deleting', () => {
    it('keeps the answer chosen while the message before it failed', async () => {
      let refuse: (error: Error) => void = () => {};
      vi.mocked(chatApi.sendMessage).mockReturnValueOnce(
        new Promise((_, reject) => {
          refuse = reject;
        }) as never,
      );
      const i18n = await renderLoadedChat();
      fireEvent.click(screen.getByRole('button', { name: 'reply m1' }));
      typeMessage(i18n, 'primera');
      send(i18n);
      fireEvent.click(screen.getByRole('button', { name: 'reply m2' }));
      await act(async () => refuse(new Error('down')));

      typeMessage(i18n, 'segunda');
      send(i18n);
      await waitFor(() =>
        expect(chatApi.sendMessage).toHaveBeenLastCalledWith(
          expect.objectContaining({ content: 'segunda', replyToId: 'm2' }),
        ),
      );
    });

    it('sends a reply to the chosen message, or cancels it', async () => {
      const i18n = await renderLoadedChat();

      fireEvent.click(screen.getByRole('button', { name: 'reply m1' }));
      expect(
        screen.getByText(
          i18n.t('chat.replying_to', { username: i18n.t('chat.user') }),
        ),
      ).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('chat.cancel_reply') }),
      );
      expect(
        screen.queryByText(
          i18n.t('chat.replying_to', { username: i18n.t('chat.user') }),
        ),
      ).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'reply m1' }));
      typeMessage(i18n, 'respuesta');
      send(i18n);

      await waitFor(() =>
        expect(chatApi.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({ content: 'respuesta', replyToId: 'm1' }),
        ),
      );
    });

    it('hides the text of an encrypted message in the reply preview', async () => {
      vi.mocked(chatApi.getMessages).mockResolvedValue({
        data: [message('m9', 'p2', '{"ciphertext":"abc"}')],
      } as never);
      const { i18n } = renderChat();
      await screen.findByTestId('message-m9');

      fireEvent.click(screen.getByRole('button', { name: 'reply m9' }));

      expect(
        screen.getByText(`🔒 ${i18n!.t('chat.secure_message')}`),
      ).toBeInTheDocument();
    });

    it('edits a message instead of sending a new one, without waiting for the live event', async () => {
      vi.mocked(chatApi.editMessage).mockResolvedValue({
        data: { ...message('m2', 'me', 'qué tal estás'), isEdited: true },
      } as never);
      const i18n = await renderLoadedChat();

      fireEvent.click(screen.getByRole('button', { name: 'edit m2' }));
      expect(
        screen.getByText(i18n.t('chat.editing_message')),
      ).toBeInTheDocument();
      expect(
        screen.getByPlaceholderText(i18n.t('chat.type_message')),
      ).toHaveValue('qué tal');

      typeMessage(i18n, 'qué tal estás');
      send(i18n);

      expect(await screen.findByText('qué tal estás')).toBeInTheDocument();
      expect(chatApi.editMessage).toHaveBeenCalledWith('m2', 'qué tal estás');
      expect(chatApi.sendMessage).not.toHaveBeenCalled();
      expect(screen.getAllByTestId(/^message-/)).toHaveLength(2);
    });

    it('keeps the old text when the edit is refused, and goes on changing that message', async () => {
      vi.mocked(chatApi.editMessage).mockRejectedValueOnce(new Error('down'));
      const i18n = await renderLoadedChat();

      fireEvent.click(screen.getByRole('button', { name: 'edit m2' }));
      typeMessage(i18n, 'no se guarda');
      send(i18n);

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(i18n.t('chat.send_error')),
      );
      expect(
        within(screen.getByTestId('message-m2')).getByText('qué tal'),
      ).toBeInTheDocument();

      // Sent again as it is, it is still that change and not a new message.
      expect(
        screen.getByText(i18n.t('chat.editing_message')),
      ).toBeInTheDocument();
      vi.mocked(chatApi.editMessage).mockResolvedValueOnce({
        data: message('m2', 'me', 'no se guarda'),
      } as never);
      send(i18n);
      expect(await screen.findByText('no se guarda')).toBeInTheDocument();
      expect(chatApi.editMessage).toHaveBeenCalledTimes(2);
      expect(chatApi.sendMessage).not.toHaveBeenCalled();
    });

    it('shows a message edited by the other person as it arrives', async () => {
      await renderLoadedChat();

      emit('message_edited', message('m1', 'p2', 'hola a todos'));
      emit('message_edited', {
        ...message('m1', 'p2', 'otra conversación'),
        conversationId: 'c2',
      });

      expect(screen.getByText('hola a todos')).toBeInTheDocument();
    });

    it('keeps the reactions and the quote of a message that is edited', async () => {
      vi.mocked(chatApi.getMessages).mockResolvedValue({
        data: [
          {
            ...message('m1', 'p2', 'hola'),
            replyTo: message('m0', 'me', 'buenas'),
          },
        ],
      } as never);
      await renderLoadedChat();
      emit('message_reaction', {
        id: 'r1',
        messageId: 'm1',
        profileId: 'p2',
        reaction: '🔥',
      });

      // What tells of an edit carries the message without its reactions.
      const { reactions: _reactions, ...edited } = message(
        'm1',
        'p2',
        'hola a todos',
      );
      emit('message_edited', edited);

      expect(await screen.findByText('hola a todos')).toBeInTheDocument();
      expect(screen.getByTestId('reactions-m1')).toHaveTextContent('p2:🔥');
      expect(screen.getByText('buenas')).toBeInTheDocument();
    });

    it('brings back what was being written once a message is changed, or not', async () => {
      vi.mocked(chatApi.editMessage)
        .mockRejectedValueOnce(new Error('down'))
        .mockResolvedValueOnce({
          data: message('m2', 'me', 'cambiado'),
        } as never);
      const i18n = await renderLoadedChat();
      const box = screen.getByPlaceholderText(i18n.t('chat.type_message'));
      typeMessage(i18n, 'a medias');

      fireEvent.click(screen.getByRole('button', { name: 'edit m2' }));
      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('chat.cancel_edit') }),
      );
      expect(box).toHaveValue('a medias');

      // Refused, the change is in the box again; accepted, what was before it.
      fireEvent.click(screen.getByRole('button', { name: 'edit m2' }));
      typeMessage(i18n, 'cambiado');
      send(i18n);
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      expect(box).toHaveValue('cambiado');
      send(i18n);
      await screen.findByText('cambiado');
      expect(box).toHaveValue('a medias');
    });

    it('answering a message stops changing another', async () => {
      const i18n = await renderLoadedChat();
      fireEvent.click(screen.getByRole('button', { name: 'edit m2' }));
      fireEvent.click(screen.getByRole('button', { name: 'reply m1' }));
      expect(screen.queryByText(i18n.t('chat.editing_message'))).toBeNull();

      typeMessage(i18n, 'respuesta');
      send(i18n);
      await waitFor(() =>
        expect(chatApi.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({ content: 'respuesta', replyToId: 'm1' }),
        ),
      );
      expect(chatApi.editMessage).not.toHaveBeenCalled();
    });

    it('leaves editing without changing the message', async () => {
      const i18n = await renderLoadedChat();
      fireEvent.click(screen.getByRole('button', { name: 'edit m2' }));

      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('chat.cancel_edit') }),
      );

      expect(
        screen.queryByText(i18n.t('chat.editing_message')),
      ).not.toBeInTheDocument();
      expect(
        screen.getByPlaceholderText(i18n.t('chat.type_message')),
      ).toHaveValue('');
    });

    it('deletes a message, and says so when it cannot', async () => {
      vi.mocked(chatApi.deleteMessage).mockResolvedValueOnce({} as never);
      const i18n = await renderLoadedChat();

      fireEvent.click(screen.getByRole('button', { name: 'delete m2' }));

      expect(await screen.findByText('deleted message')).toBeInTheDocument();
      expect(chatApi.deleteMessage).toHaveBeenCalledWith('m2');

      vi.mocked(chatApi.deleteMessage).mockRejectedValueOnce(new Error('down'));
      fireEvent.click(screen.getByRole('button', { name: 'delete m1' }));

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          i18n.t('chat.delete_message_error'),
        ),
      );
      expect(screen.getByText('hola')).toBeInTheDocument();
    });
  });

  describe('reactions', () => {
    it('adds my reaction, tells the server and removes it when chosen again', async () => {
      await renderLoadedChat();

      fireEvent.click(screen.getByRole('button', { name: 'react m1' }));

      expect(socket.emit).toHaveBeenCalledWith('send_reaction', {
        messageId: 'm1',
        conversationId: 'c1',
        reaction: '🔥',
      });
      expect(screen.getByTestId('reactions-m1')).toHaveTextContent('me:🔥');

      fireEvent.click(screen.getByRole('button', { name: 'react m1' }));
      expect(screen.getByTestId('reactions-m1')).toHaveTextContent('');
    });

    it('shows the reactions of other people as they arrive', async () => {
      await renderLoadedChat();

      emit('message_reaction', {
        messageId: 'm2',
        profileId: 'p2',
        reaction: '❤️',
      });
      expect(screen.getByTestId('reactions-m2')).toHaveTextContent('p2:❤️');

      emit('message_reaction', {
        messageId: 'm2',
        profileId: 'p2',
        reaction: '😂',
      });
      expect(screen.getByTestId('reactions-m2')).toHaveTextContent('p2:😂');
    });
  });

  describe('messages arriving while the conversation is open', () => {
    it('adds a new message and marks it as read', async () => {
      await renderLoadedChat();
      await waitFor(() => expect(chatApi.markAsRead).toHaveBeenCalledTimes(1));

      emit('receiveMessage', message('m3', 'p2', 'recién llegado'));

      expect(screen.getByText('recién llegado')).toBeInTheDocument();
      await waitFor(() => expect(chatApi.markAsRead).toHaveBeenCalledTimes(2));
      expect(socketState.markRead).toHaveBeenLastCalledWith('c1', 'p2');
    });

    it('puts a message sent from outside the chat at the end, and keeps the oldest', async () => {
      await renderLoadedChat();

      // A shared post or a forwarded message carries no id of this app.
      emit('receiveMessage', message('m3', 'p2', 'mira esto'));

      expect(await screen.findByText('mira esto')).toBeInTheDocument();
      expect(
        screen.getAllByTestId(/^message-/).map((el) => el.dataset.testid),
      ).toEqual(['message-m1', 'message-m2', 'message-m3']);
    });

    it('ignores messages of other conversations and repeated ones', async () => {
      await renderLoadedChat();

      emit('receiveMessage', {
        ...message('m4', 'p2', 'otra conversación'),
        conversationId: 'c2',
      });
      emit('receiveMessage', message('m1', 'p2', 'hola'));

      expect(screen.queryByText('otra conversación')).not.toBeInTheDocument();
      expect(screen.getAllByTestId(/^message-/)).toHaveLength(2);
    });

    it('removes a message that was deleted for everyone', async () => {
      await renderLoadedChat();

      emit('message_deleted', { messageId: 'm1' });

      expect(screen.getByText('deleted message')).toBeInTheDocument();
      expect(screen.queryByText('hola')).not.toBeInTheDocument();
    });

    it('takes the photo of a deleted message off the screen at once', async () => {
      await renderLoadedChat();
      emit('receiveMessage', {
        ...message('m9', 'p2', ''),
        url: 'https://cdn.example.com/photo.jpg',
        mediaType: 'image',
      });
      expect(screen.getByAltText('of m9')).toBeInTheDocument();

      emit('message_deleted', { messageId: 'm9' });

      expect(screen.queryByAltText('of m9')).not.toBeInTheDocument();
    });
  });

  describe('message requests', () => {
    beforeEach(() => {
      vi.mocked(chatApi.getConversation).mockResolvedValue({
        data: directConversation({
          participants: [
            { id: 'cp1', profileId: 'me', profile: ME, hasAccepted: false },
            { id: 'cp2', profileId: 'p2', profile: ANA, hasAccepted: true },
          ],
        }),
      } as never);
    });

    it('asks before answering and does not reveal that the request was read', async () => {
      const i18n = await renderLoadedChat();

      expect(
        await screen.findByText(i18n.t('chat.request_title')),
      ).toBeInTheDocument();
      expect(
        screen.queryByPlaceholderText(i18n.t('chat.type_message')),
      ).not.toBeInTheDocument();
      expect(chatApi.markAsRead).not.toHaveBeenCalled();
      expect(socketState.markRead).not.toHaveBeenCalled();

      emit('receiveMessage', message('m3', 'p2', 'sigues ahí?'));

      expect(screen.getByText('sigues ahí?')).toBeInTheDocument();
      expect(chatApi.markAsRead).not.toHaveBeenCalled();
    });

    it('accepts the request and opens the message box', async () => {
      vi.mocked(chatApi.acceptRequest).mockResolvedValue({} as never);
      const i18n = await renderLoadedChat();

      fireEvent.click(
        await screen.findByRole('button', { name: i18n.t('chat.accept') }),
      );

      expect(
        await screen.findByPlaceholderText(i18n.t('chat.type_message')),
      ).toBeInTheDocument();
      expect(chatApi.acceptRequest).toHaveBeenCalledWith('c1');
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith(
          i18n.t('chat.request_accepted'),
        ),
      );
      expect(chatApi.markAsRead).toHaveBeenCalledWith('c1');
    });

    it('says so when the request cannot be accepted', async () => {
      vi.mocked(chatApi.acceptRequest).mockRejectedValue(new Error('down'));
      const i18n = await renderLoadedChat();

      fireEvent.click(
        await screen.findByRole('button', { name: i18n.t('chat.accept') }),
      );

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          i18n.t('chat.request_accept_error'),
        ),
      );
      expect(
        screen.getByText(i18n.t('chat.request_title')),
      ).toBeInTheDocument();
    });

    it('declines the request and returns to the inbox', async () => {
      vi.mocked(chatApi.declineRequest).mockResolvedValue({} as never);
      const i18n = await renderLoadedChat();

      fireEvent.click(
        await screen.findByRole('button', { name: i18n.t('chat.decline') }),
      );

      await waitFor(() =>
        expect(mockNavigate).toHaveBeenCalledWith('/direct/inbox'),
      );
      expect(chatApi.declineRequest).toHaveBeenCalledWith('c1');
      expect(toast.success).toHaveBeenCalledWith(
        i18n.t('chat.request_declined'),
      );
    });

    it('says so when the request cannot be declined', async () => {
      vi.mocked(chatApi.declineRequest).mockRejectedValue(new Error('down'));
      const i18n = await renderLoadedChat();

      fireEvent.click(
        await screen.findByRole('button', { name: i18n.t('chat.decline') }),
      );

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          i18n.t('chat.request_decline_error'),
        ),
      );
      expect(mockNavigate).not.toHaveBeenCalled();
    });
  });

  describe('deleting the conversation', () => {
    async function openMenu() {
      const i18n = await renderLoadedChat();
      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('chat.more_options') }),
      );
      return i18n;
    }

    // Deleting removes the chat from your inbox only: nobody deletes it
    // for the others.
    const CASES = [
      ['chat.delete_for_me', 'me', 'chat.delete_confirm.me_title'],
    ] as const;

    /** The confirmation that deleting asks for, found by its question. */
    async function confirmation(i18n: I18nInstance, titleKey: string) {
      const question = await screen.findByRole('heading', {
        name: i18n.t(titleKey),
      });
      return question.closest('[role="dialog"]') as HTMLElement;
    }

    it.each(CASES)(
      '%s asks first, then deletes it and returns to the inbox',
      async (key, mode, titleKey) => {
        vi.mocked(chatApi.deleteConversation).mockResolvedValue({} as never);
        const i18n = await openMenu();
        typeMessage(i18n, 'a medias');

        fireEvent.click(screen.getByRole('button', { name: i18n.t(key) }));

        // Nothing is deleted until the question is answered.
        const dialog = await confirmation(i18n, titleKey);
        expect(chatApi.deleteConversation).not.toHaveBeenCalled();

        fireEvent.click(
          within(dialog).getByRole('button', { name: i18n.t(key) }),
        );

        await waitFor(() =>
          expect(mockNavigate).toHaveBeenCalledWith('/direct/inbox'),
        );
        expect(chatApi.deleteConversation).toHaveBeenCalledWith('c1', mode);
        expect(useUnsentMessagesStore.getState().messages).toEqual({});
      },
    );

    it.each(CASES)(
      '%s from the details asks first too',
      async (key, mode, titleKey) => {
        vi.mocked(chatApi.deleteConversation).mockResolvedValue({} as never);
        const i18n = await renderLoadedChat();
        fireEvent.click(await screen.findByText('Ana Ruiz'));
        const details = await screen.findByRole('dialog', {
          name: i18n.t('chat.details.title'),
        });

        fireEvent.click(
          within(details).getByRole('button', {
            name: new RegExp(i18n.t(key)),
          }),
        );

        const dialog = await confirmation(i18n, titleKey);
        expect(chatApi.deleteConversation).not.toHaveBeenCalled();
        fireEvent.click(
          within(dialog).getByRole('button', { name: i18n.t(key) }),
        );

        await waitFor(() =>
          expect(chatApi.deleteConversation).toHaveBeenCalledWith('c1', mode),
        );
      },
    );

    it('in a group, offers leaving it, and asks first', async () => {
      vi.mocked(chatApi.getConversation).mockResolvedValue({
        data: groupConversation(),
      } as never);
      vi.mocked(chatApi.deleteConversation).mockResolvedValue({} as never);
      const i18n = await openMenu();

      expect(
        screen.queryByRole('button', { name: i18n.t('chat.delete_for_me') }),
      ).not.toBeInTheDocument();
      fireEvent.click(
        screen.getByRole('button', {
          name: i18n.t('chat.group_details.leave_group'),
        }),
      );
      const dialog = await confirmation(i18n, 'chat.group_details.leave_group');
      expect(
        within(dialog).getByText(i18n.t('chat.group_details.leave_confirm')),
      ).toBeInTheDocument();
      expect(chatApi.deleteConversation).not.toHaveBeenCalled();

      fireEvent.click(
        within(dialog).getByRole('button', {
          name: i18n.t('chat.group_details.leave_group'),
        }),
      );
      await waitFor(() =>
        expect(chatApi.deleteConversation).toHaveBeenCalledWith('c1', 'me'),
      );
    });

    it('keeps the conversation when the question is answered with no', async () => {
      const i18n = await openMenu();
      fireEvent.click(
        screen.getByRole('button', {
          name: i18n.t('chat.delete_for_me'),
        }),
      );
      const dialog = await confirmation(i18n, 'chat.delete_confirm.me_title');

      fireEvent.click(
        within(dialog).getByRole('button', { name: i18n.t('chat.cancel') }),
      );

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(chatApi.deleteConversation).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('closes the details and stays in the conversation', async () => {
      const i18n = await renderLoadedChat();
      fireEvent.click(await screen.findByText('Ana Ruiz'));
      const details = await screen.findByRole('dialog', {
        name: i18n.t('chat.details.title'),
      });

      fireEvent.click(
        within(details).getByRole('button', {
          name: i18n.t('common.close_dialog'),
        }),
      );

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(chatApi.deleteConversation).not.toHaveBeenCalled();
    });

    it('stays in the conversation and says so when it cannot be deleted', async () => {
      vi.mocked(chatApi.deleteConversation).mockRejectedValue(
        new Error('down'),
      );
      const i18n = await openMenu();

      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('chat.delete_for_me') }),
      );
      const dialog = await confirmation(i18n, 'chat.delete_confirm.me_title');
      fireEvent.click(
        within(dialog).getByRole('button', {
          name: i18n.t('chat.delete_for_me'),
        }),
      );

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          i18n.t('chat.delete_chat_error'),
        ),
      );
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('closes the menu without deleting', async () => {
      const i18n = await openMenu();

      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('common.close_menu') }),
      );

      expect(
        screen.queryByRole('button', { name: i18n.t('chat.delete_for_me') }),
      ).not.toBeInTheDocument();
      expect(chatApi.deleteConversation).not.toHaveBeenCalled();
    });
  });

  describe('calls', () => {
    it.each([
      ['chat.audio_call', 'audio'],
      ['chat.video_call', 'video'],
    ] as const)('%s starts a call with the other person', async (key, kind) => {
      const i18n = await renderLoadedChat();

      fireEvent.click(await screen.findByRole('button', { name: i18n.t(key) }));

      expect(initiateCall).toHaveBeenCalledWith('p2', kind, {
        id: 'p2',
        profile: { username: 'ana', fullName: 'Ana Ruiz', avatar: 'ana.jpg' },
      });
    });
  });

  it('shows the conversation on its plain panel, with no glow of the brand colours behind it', async () => {
    await renderLoadedChat();

    expect(document.querySelector('[class*="blur-["]')).toBeNull();
    expect(document.querySelector('.mix-blend-screen')).toBeNull();
  });

  it('offers no way to put a price on a message', async () => {
    await renderLoadedChat();
    expect(
      screen.queryByRole('button', { name: /mensaje de pago|paid message/i }),
    ).not.toBeInTheDocument();
  });

  describe('emojis', () => {
    it('puts the chosen emoji where the cursor is and keeps the panel open', async () => {
      const i18n = await renderLoadedChat();
      const box = screen.getByPlaceholderText(
        i18n.t('chat.type_message'),
      ) as HTMLTextAreaElement;
      typeMessage(i18n, 'hola');
      box.setSelectionRange(2, 2);

      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('chat.add_emoji') }),
      );
      fireEvent.click(screen.getByRole('button', { name: '🎉' }));

      expect(box).toHaveValue('ho🎉la');
      expect(
        screen.getByRole('group', { name: i18n.t('chat.emoji_panel') }),
      ).toBeInTheDocument();
    });

    it('adds an emoji to an empty message and sends it', async () => {
      const i18n = await renderLoadedChat();

      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('chat.add_emoji') }),
      );
      fireEvent.click(screen.getByRole('button', { name: '❤️' }));
      send(i18n);

      await waitFor(() =>
        expect(chatApi.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({ content: '❤️' }),
        ),
      );
      expect(
        screen.queryByRole('group', { name: i18n.t('chat.emoji_panel') }),
      ).not.toBeInTheDocument();
    });

    it('adds no emoji to a message already at its limit', async () => {
      const i18n = await renderLoadedChat();
      const box = screen.getByPlaceholderText(
        i18n.t('chat.type_message'),
      ) as HTMLTextAreaElement;
      const full = 'a'.repeat(5000);
      typeMessage(i18n, full);
      box.setSelectionRange(5000, 5000);

      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('chat.add_emoji') }),
      );
      fireEvent.click(screen.getByRole('button', { name: '🎉' }));

      expect(box).toHaveValue(full);
    });

    it('closes the panel from its button', async () => {
      const i18n = await renderLoadedChat();
      const toggle = screen.getByRole('button', {
        name: i18n.t('chat.add_emoji'),
      });

      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      fireEvent.click(toggle);

      expect(
        screen.queryByRole('group', { name: i18n.t('chat.emoji_panel') }),
      ).not.toBeInTheDocument();
    });
  });

  describe('images', () => {
    const image = (size = 1024) => {
      const file = new File(['x'], 'foto.png', { type: 'image/png' });
      Object.defineProperty(file, 'size', { value: size });
      return file;
    };
    const fileInput = () =>
      document.querySelector('input[type="file"]') as HTMLInputElement;

    it('uploads the image and sends it as a message', async () => {
      vi.mocked(uploadApi.upload).mockResolvedValue({
        data: { url: 'https://cdn.test/foto.png' },
      } as never);
      const i18n = await renderLoadedChat();

      fireEvent.change(fileInput(), { target: { files: [image()] } });

      await waitFor(() =>
        expect(chatApi.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            conversationId: 'c1',
            mediaUrl: 'https://cdn.test/foto.png',
            mediaType: 'image',
          }),
        ),
      );
      expect(
        JSON.parse(vi.mocked(chatApi.sendMessage).mock.calls[0][0].content),
      ).toEqual({
        text: i18n.t('chat.sent_image'),
        originalName: 'foto.png',
        originalType: 'image/png',
      });
      await waitFor(() =>
        expect(
          screen.queryByText(i18n.t('chat.uploading_attachment')),
        ).not.toBeInTheDocument(),
      );
    });

    it('refuses an image over 50 MB', async () => {
      const i18n = await renderLoadedChat();

      fireEvent.change(fileInput(), {
        target: { files: [image(50 * 1024 * 1024 + 1)] },
      });

      expect(toast.error).toHaveBeenCalledWith(i18n.t('chat.file_too_large'));
      expect(uploadApi.upload).not.toHaveBeenCalled();
    });

    it('says so when the image cannot be uploaded', async () => {
      vi.mocked(uploadApi.upload).mockRejectedValue(new Error('down'));
      const i18n = await renderLoadedChat();

      fireEvent.change(fileInput(), { target: { files: [image()] } });

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(i18n.t('chat.send_error')),
      );
      expect(chatApi.sendMessage).not.toHaveBeenCalled();
      expect(screen.getAllByTestId(/^message-/)).toHaveLength(2);
    });

    it('opens the file chooser when the device has no native picker', async () => {
      const i18n = await renderLoadedChat();
      const click = vi.spyOn(fileInput(), 'click');

      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('chat.attach_image') }),
      );

      await waitFor(() => expect(click).toHaveBeenCalled());
      expect(pickNativeImage).toHaveBeenCalled();
    });
  });

  describe('voice notes', () => {
    async function record(i18n: I18nInstance) {
      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('chat.record_voice') }),
      );
    }

    it('sends the recorded voice note', async () => {
      const i18n = await renderLoadedChat();
      await record(i18n);

      fireEvent.click(
        screen.getByRole('button', { name: 'send recorded voice' }),
      );

      await waitFor(() =>
        expect(chatApi.sendMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            conversationId: 'c1',
            content: i18n.t('chat.voice_note'),
            voiceUrl: 'https://cdn.test/voice.webm',
            voiceDuration: 3,
            voiceWaveform: [1, 2],
          }),
        ),
      );
      expect(
        await screen.findByPlaceholderText(i18n.t('chat.type_message')),
      ).toBeInTheDocument();
    });

    it('says so when the voice note cannot be sent', async () => {
      vi.mocked(chatApi.sendMessage).mockRejectedValue(new Error('down'));
      const i18n = await renderLoadedChat();
      await record(i18n);

      fireEvent.click(
        screen.getByRole('button', { name: 'send recorded voice' }),
      );

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(i18n.t('chat.send_error')),
      );
      expect(screen.getAllByTestId(/^message-/)).toHaveLength(2);
    });

    it('returns to the message box when the recording is cancelled', async () => {
      const i18n = await renderLoadedChat();
      await record(i18n);

      fireEvent.click(screen.getByRole('button', { name: 'cancel recording' }));

      expect(
        screen.getByPlaceholderText(i18n.t('chat.type_message')),
      ).toBeInTheDocument();
      expect(chatApi.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('GIFs', () => {
    it('offers no GIF button when the server offers no GIFs', async () => {
      gifsStatus.mockResolvedValue({ data: { available: false } });
      const i18n = await renderLoadedChat();
      await waitFor(() => expect(gifsStatus).toHaveBeenCalled());

      expect(
        screen.queryByRole('button', { name: i18n.t('chat.send_gif') }),
      ).not.toBeInTheDocument();
    });

    it('sends the picked GIF on its own, by its id', async () => {
      const i18n = await renderLoadedChat();

      fireEvent.click(
        await screen.findByRole('button', { name: i18n.t('chat.send_gif') }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'pick a gif' }));

      await waitFor(() =>
        expect(chatApi.sendMessage).toHaveBeenCalledWith({
          conversationId: 'c1',
          content: '',
          gifId: 'abc123',
          tempId: expect.any(String),
        }),
      );
      expect(screen.queryByTestId('gif-picker')).not.toBeInTheDocument();
    });

    it('takes the GIF back out and says so when it cannot be sent', async () => {
      vi.mocked(chatApi.sendMessage).mockRejectedValue(new Error('down'));
      const i18n = await renderLoadedChat();

      fireEvent.click(
        await screen.findByRole('button', { name: i18n.t('chat.send_gif') }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'pick a gif' }));

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(i18n.t('chat.send_error')),
      );
      expect(screen.getAllByTestId(/^message-/)).toHaveLength(2);
    });

    it('closes the picker without sending', async () => {
      const i18n = await renderLoadedChat();

      fireEvent.click(
        await screen.findByRole('button', { name: i18n.t('chat.send_gif') }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'close gifs' }));

      expect(screen.queryByTestId('gif-picker')).not.toBeInTheDocument();
      expect(chatApi.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('group conversations', () => {
    beforeEach(() => {
      vi.mocked(chatApi.getConversation).mockResolvedValue({
        data: groupConversation(),
      } as never);
    });

    it('shows the group, its size and no call buttons', async () => {
      const i18n = await renderLoadedChat();

      expect(await screen.findByText('Trip')).toBeInTheDocument();
      expect(
        screen.getByText(i18n.t('chat.members', { count: 3 })),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: i18n.t('chat.audio_call') }),
      ).not.toBeInTheDocument();
      expect(socketState.markRead).not.toHaveBeenCalled();

      typeMessage(i18n, 'hola grupo');
      expect(socketState.startTyping).not.toHaveBeenCalled();
    });

    it('names who is typing, or how many', async () => {
      socketState.typingUsers = { c1: ['p2'] };
      const i18n = await renderLoadedChat();

      expect(
        await screen.findByText(i18n.t('chat.is_typing', { username: 'ana' })),
      ).toBeInTheDocument();
    });

    it('counts the people typing when there are several', async () => {
      socketState.typingUsers = { c1: ['p2', 'p3'] };
      const i18n = await renderLoadedChat();

      expect(
        await screen.findByText(i18n.t('chat.people_typing', { count: 2 })),
      ).toBeInTheDocument();
    });

    it('renames the group, removes a member and leaves from the details', async () => {
      vi.mocked(chatApi.updateGroup).mockResolvedValue({
        data: { ...groupConversation(), name: 'Renamed' },
      } as never);
      vi.mocked(chatApi.removeParticipant).mockResolvedValue({
        data: {
          ...groupConversation(),
          name: 'Renamed',
          participants: groupConversation().participants.slice(0, 2),
        },
      } as never);
      vi.mocked(chatApi.leaveGroup).mockResolvedValue({} as never);
      const i18n = await renderLoadedChat();

      fireEvent.click(await screen.findByText('Trip'));
      fireEvent.click(screen.getByRole('button', { name: 'rename group' }));

      expect(await screen.findByText('Renamed')).toBeInTheDocument();
      expect(chatApi.updateGroup).toHaveBeenCalledWith('c1', {
        name: 'Renamed',
      });

      fireEvent.click(screen.getByRole('button', { name: 'remove member' }));
      expect(
        await screen.findByText(i18n.t('chat.members', { count: 2 })),
      ).toBeInTheDocument();
      expect(chatApi.removeParticipant).toHaveBeenCalledWith('c1', 'p3');

      fireEvent.click(screen.getByRole('button', { name: 'leave group' }));
      await waitFor(() =>
        expect(mockNavigate).toHaveBeenCalledWith('/direct/inbox'),
      );

      fireEvent.click(screen.getByRole('button', { name: 'close details' }));
      expect(screen.queryByTestId('group-details')).not.toBeInTheDocument();
    });

    it('follows what another admin changes, and nothing of another group', async () => {
      const i18n = await renderLoadedChat();
      expect((await screen.findAllByText('Trip')).length).toBeGreaterThan(0);

      emit('conversation_updated', { ...groupConversation(), id: 'c2' });
      emit('conversation_updated', {
        ...groupConversation(),
        name: 'Weekend',
        participants: groupConversation().participants.slice(0, 2),
      });

      expect((await screen.findAllByText('Weekend')).length).toBeGreaterThan(0);
      expect(screen.queryByText('Trip')).not.toBeInTheDocument();
      expect(
        screen.getByText(i18n.t('chat.members', { count: 2 })),
      ).toBeInTheDocument();
      expect(screen.getByText('hola')).toBeInTheDocument();
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('closes and says why when the person is taken out of the group', async () => {
      const i18n = await renderLoadedChat();
      await screen.findAllByText('Trip');

      emit('conversation_updated', {
        ...groupConversation(),
        participants: groupConversation().participants.slice(1),
      });

      expect(mockNavigate).toHaveBeenCalledWith('/direct/inbox');
      expect(toast).toHaveBeenCalledWith(i18n.t('chat.no_longer_in_group'));
    });

    it('keeps the group as it was when a change fails', async () => {
      vi.mocked(chatApi.updateGroup).mockRejectedValue(new Error('down'));
      vi.mocked(chatApi.removeParticipant).mockRejectedValue(new Error('down'));
      vi.mocked(chatApi.leaveGroup).mockRejectedValue(new Error('down'));
      const i18n = await renderLoadedChat();

      fireEvent.click(await screen.findByText('Trip'));
      fireEvent.click(screen.getByRole('button', { name: 'rename group' }));
      fireEvent.click(screen.getByRole('button', { name: 'remove member' }));
      fireEvent.click(screen.getByRole('button', { name: 'leave group' }));

      await waitFor(() => expect(chatApi.leaveGroup).toHaveBeenCalled());
      expect(toast.error).toHaveBeenCalledWith(
        i18n.t('chat.update_group_error'),
      );
      expect(screen.getAllByText('Trip').length).toBeGreaterThan(0);
      expect(
        screen.getByText(i18n.t('chat.members', { count: 3 })),
      ).toBeInTheDocument();
      expect(mockNavigate).not.toHaveBeenCalled();
    });
  });

  describe('group admins', () => {
    // The person is the group's only admin.
    const adminGroup = () => ({
      ...groupConversation(),
      participants: groupConversation().participants.map((p) =>
        p.profileId === 'me' ? { ...p, isAdmin: true } : p,
      ),
    });
    const notice = (id: string, senderId: string) => ({
      ...message(id, senderId, ''),
      kind: 'ADMIN_GRANTED' as const,
    });

    beforeEach(() => {
      vi.mocked(chatApi.getConversation).mockResolvedValue({
        data: adminGroup(),
      } as never);
      vi.mocked(chatApi.leaveGroup).mockResolvedValue({} as never);
    });

    async function openLeave(i18n: I18nInstance) {
      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('chat.more_options') }),
      );
      fireEvent.click(
        screen.getByRole('button', {
          name: i18n.t('chat.group_details.leave_group'),
        }),
      );
      return screen.findByRole('dialog', {
        name: i18n.t('chat.choose_admin.title'),
      });
    }

    it('shows a notice as a line from the app in the reader language, not as a message', async () => {
      vi.mocked(chatApi.getMessages).mockResolvedValue({
        data: [...HISTORY, notice('n1', 'p2'), notice('n2', 'me')],
      } as never);
      const i18n = await renderLoadedChat();

      expect(
        await screen.findByText(
          i18n.t('chat.notice.admin_granted', { name: 'Ana Ruiz' }),
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText(i18n.t('chat.notice.you_admin')),
      ).toBeInTheDocument();
      // No bubble, so no reply, reaction, edit or delete.
      expect(screen.queryByTestId('message-n1')).not.toBeInTheDocument();
      expect(screen.queryByTestId('message-n2')).not.toBeInTheDocument();
    });

    it('names a member no longer in the group by the notice sender, or as someone', async () => {
      vi.mocked(chatApi.getMessages).mockResolvedValue({
        data: [
          ...HISTORY,
          { ...notice('n1', 'gone-1'), sender: { username: 'old_friend' } },
          notice('n2', 'gone-2'),
        ],
      } as never);
      const i18n = await renderLoadedChat();

      expect(
        await screen.findByText(
          i18n.t('chat.notice.admin_granted', { name: 'old_friend' }),
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          i18n.t('chat.notice.admin_granted', {
            name: i18n.t('chat.notice.someone'),
          }),
        ),
      ).toBeInTheDocument();
    });

    it('names a member in a block with the reader as unavailable in a notice', async () => {
      vi.mocked(chatApi.getMessages).mockResolvedValue({
        data: [
          ...HISTORY,
          {
            ...notice('n1', 'gone-1'),
            sender: { id: 'gone-1', username: null, unavailable: true },
          },
        ],
      } as never);
      const i18n = await renderLoadedChat();

      expect(
        await screen.findByText(
          i18n.t('chat.notice.admin_granted', {
            name: i18n.t('chat.unavailable_user'),
          }),
        ),
      ).toBeInTheDocument();
    });

    it('a notice arriving is shown once, is not marked read, and the member it names is admin from then on', async () => {
      const i18n = await renderLoadedChat();
      await waitFor(() => expect(chatApi.markAsRead).toHaveBeenCalledTimes(1));

      emit('receiveMessage', notice('n3', 'p2'));
      emit('receiveMessage', notice('n3', 'p2'));

      expect(
        screen.getAllByText(
          i18n.t('chat.notice.admin_granted', { name: 'Ana Ruiz' }),
        ),
      ).toHaveLength(1);
      expect(chatApi.markAsRead).toHaveBeenCalledTimes(1);
      expect(socketState.markRead).not.toHaveBeenCalled();

      // With Ana admin too, leaving no longer asks who comes next.
      fireEvent.click(
        screen.getByRole('button', { name: i18n.t('chat.more_options') }),
      );
      fireEvent.click(
        screen.getByRole('button', {
          name: i18n.t('chat.group_details.leave_group'),
        }),
      );
      expect(
        await screen.findByText(i18n.t('chat.group_details.leave_confirm')),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('dialog', {
          name: i18n.t('chat.choose_admin.title'),
        }),
      ).not.toBeInTheDocument();
    });

    it('the only admin leaving chooses the next admin, and both happen together', async () => {
      const i18n = await renderLoadedChat();
      const sheet = await openLeave(i18n);

      const confirm = within(sheet).getByRole('button', {
        name: i18n.t('chat.choose_admin.make_admin_and_leave'),
      });
      expect(confirm).toBeDisabled();
      fireEvent.click(within(sheet).getByRole('button', { name: /Ana Ruiz/ }));
      fireEvent.click(confirm);

      await waitFor(() =>
        expect(chatApi.leaveGroup).toHaveBeenCalledWith('c1', 'p2'),
      );
      expect(chatApi.deleteConversation).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(mockNavigate).toHaveBeenCalledWith('/direct/inbox'),
      );
    });

    it('the only admin may leave and let the group choose', async () => {
      const i18n = await renderLoadedChat();
      const sheet = await openLeave(i18n);

      fireEvent.click(
        within(sheet).getByRole('button', {
          name: i18n.t('chat.choose_admin.leave_and_group_chooses'),
        }),
      );

      await waitFor(() =>
        expect(chatApi.leaveGroup).toHaveBeenCalledWith('c1'),
      );
    });

    it('says why when the member chosen cannot be admin', async () => {
      vi.mocked(chatApi.leaveGroup).mockRejectedValue({
        isAxiosError: true,
        response: {
          status: 400,
          data: { errorCode: 'GROUP_ADMIN_NOT_ELIGIBLE' },
        },
      });
      const i18n = await renderLoadedChat();
      const sheet = await openLeave(i18n);

      fireEvent.click(within(sheet).getByRole('button', { name: /Ana Ruiz/ }));
      fireEvent.click(
        within(sheet).getByRole('button', {
          name: i18n.t('chat.choose_admin.make_admin_and_leave'),
        }),
      );

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          i18n.t('errors.codes.GROUP_ADMIN_NOT_ELIGIBLE'),
        ),
      );
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('stays in the group and says so when leaving fails', async () => {
      vi.mocked(chatApi.leaveGroup).mockRejectedValue(new Error('down'));
      const i18n = await renderLoadedChat();
      const sheet = await openLeave(i18n);

      fireEvent.click(
        within(sheet).getByRole('button', {
          name: i18n.t('chat.choose_admin.leave_and_group_chooses'),
        }),
      );

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          i18n.t('chat.leave_group_error'),
        ),
      );
      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('leaving from the details as the only admin opens the choice, and it can be closed', async () => {
      const i18n = await renderLoadedChat();

      fireEvent.click(await screen.findByText('Trip'));
      fireEvent.click(screen.getByRole('button', { name: 'leave group' }));

      const sheet = await screen.findByRole('dialog', {
        name: i18n.t('chat.choose_admin.title'),
      });
      expect(screen.queryByTestId('group-details')).not.toBeInTheDocument();
      expect(chatApi.leaveGroup).not.toHaveBeenCalled();

      fireEvent.click(
        within(sheet).getByRole('button', {
          name: i18n.t('common.close_dialog'),
        }),
      );
      await waitFor(() =>
        expect(
          screen.queryByRole('dialog', {
            name: i18n.t('chat.choose_admin.title'),
          }),
        ).not.toBeInTheDocument(),
      );
    });

    it('makes a member admin from the details, and says so when it fails', async () => {
      vi.mocked(chatApi.makeAdmin)
        .mockResolvedValueOnce({
          data: {
            ...adminGroup(),
            participants: adminGroup().participants.map((p) =>
              p.profileId === 'p3' ? { ...p, isAdmin: true } : p,
            ),
          },
        } as never)
        .mockRejectedValueOnce(new Error('down'));
      const i18n = await renderLoadedChat();

      fireEvent.click(await screen.findByText('Trip'));
      fireEvent.click(screen.getByRole('button', { name: 'make leo admin' }));
      await waitFor(() =>
        expect(chatApi.makeAdmin).toHaveBeenCalledWith('c1', 'p3'),
      );

      fireEvent.click(screen.getByRole('button', { name: 'make leo admin' }));
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          i18n.t('chat.make_admin_error'),
        ),
      );
    });
  });

  describe('older messages', () => {
    // A full page, the latest 50, oldest first.
    const page = Array.from({ length: 50 }, (_, i) => ({
      ...message(`m${i + 10}`, i % 2 ? 'me' : 'p2', `text ${i + 10}`),
      createdAt: new Date(Date.UTC(2026, 9, 2, 0, i)).toISOString(),
    }));
    const listOf = () =>
      screen.getByTestId('message-m10').closest('.overflow-y-auto') as Element;

    it('reads the ones before the oldest shown when the top is reached, and puts them first', async () => {
      vi.mocked(chatApi.getMessages)
        .mockResolvedValueOnce({ data: page } as never)
        .mockResolvedValueOnce({
          data: [message('m1', 'p2', 'the very first')],
        } as never);
      renderChat();
      await screen.findByText('text 10');

      fireEvent.scroll(listOf());

      expect(await screen.findByText('the very first')).toBeInTheDocument();
      expect(chatApi.getMessages).toHaveBeenLastCalledWith('c1', {
        createdAt: page[0].createdAt,
        id: 'm10',
      });
      const ids = screen
        .getAllByTestId(/^message-/)
        .map((el) => el.dataset.testid);
      expect(ids.slice(0, 2)).toEqual(['message-m1', 'message-m10']);

      // Less than a full page came back: there is nothing before it.
      fireEvent.scroll(listOf());
      expect(chatApi.getMessages).toHaveBeenCalledTimes(2);
    });

    it('asks once for older messages however many times the top is reached meanwhile', async () => {
      let answer: (v: unknown) => void = () => {};
      vi.mocked(chatApi.getMessages)
        .mockResolvedValueOnce({ data: page } as never)
        .mockImplementationOnce(
          () => new Promise((resolve) => (answer = resolve)) as never,
        );
      renderChat();
      await screen.findByText('text 10');

      fireEvent.scroll(listOf());
      fireEvent.scroll(listOf());
      fireEvent.scroll(listOf());
      expect(chatApi.getMessages).toHaveBeenCalledTimes(2);

      await act(async () => answer({ data: [message('m1', 'p2', 'old')] }));
      expect(await screen.findByText('old')).toBeInTheDocument();
    });

    it('drops older messages that arrive after another conversation was opened', async () => {
      let answer: (v: unknown) => void = () => {};
      vi.mocked(chatApi.getMessages)
        .mockResolvedValueOnce({ data: page } as never)
        .mockImplementationOnce(
          () => new Promise((resolve) => (answer = resolve)) as never,
        )
        .mockResolvedValueOnce({
          data: [message('b1', 'p2', 'in the other conversation')],
        } as never);
      renderWithProviders(
        <>
          <Link to="/direct/t/c2">open the other</Link>
          <Routes>
            <Route path="/direct/t/:id" element={<ChatWindow />} />
          </Routes>
        </>,
        { routerProps: { initialEntries: ['/direct/t/c1'] } },
      );
      await screen.findByText('text 10');
      fireEvent.scroll(listOf());

      fireEvent.click(screen.getByText('open the other'));
      await screen.findByText('in the other conversation');
      await act(async () =>
        answer({ data: [message('a0', 'p2', 'from the first conversation')] }),
      );

      expect(
        screen.queryByText('from the first conversation'),
      ).not.toBeInTheDocument();
      expect(screen.getByText('in the other conversation')).toBeInTheDocument();
    });

    it('does not ask for more when the conversation fits in one page', async () => {
      await renderLoadedChat();

      fireEvent.scroll(
        screen.getByTestId('message-m1').closest('.overflow-y-auto') as Element,
      );

      expect(chatApi.getMessages).toHaveBeenCalledTimes(1);
    });
  });
});
