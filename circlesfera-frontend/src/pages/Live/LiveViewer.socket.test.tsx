import {
  act,
  configure,
  fireEvent,
  screen,
  waitFor,
} from '@testing-library/react';
import { useState } from 'react';
import { toast } from 'react-hot-toast';
import { Link, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../../services/api';
import { useAuthStore } from '../../stores/authStore';
import { renderWithProviders } from '../../test/test-utils';
import { LIVE_ROOM } from '../../utils/liveRoom';
import LiveViewer from './LiveViewer';

type Handler = (data?: unknown) => void;

// The live screen appears after a request; a loaded machine can take more
// than the default second to draw it.
configure({ asyncUtilTimeout: 5000 });

const live = vi.hoisted(() => {
  const handlers = new Map<string, (data?: unknown) => void>();
  return {
    handlers,
    socket: {
      on: vi.fn((name: string, run: (data?: unknown) => void) =>
        handlers.set(name, run),
      ),
      off: vi.fn((name: string) => handlers.delete(name)),
      emit: vi.fn(),
    },
    hasSocket: true,
    room: {} as Record<string, unknown>,
    // Rooms made, one per token the screen connects with.
    roomsMade: [] as string[],
    navigate: vi.fn(),
    // Whether the browser lets the room play sound, and turning it on.
    canPlayAudio: true,
    startAudio: vi.fn(async () => {}),
  };
});

vi.mock('@livekit/components-styles', () => ({}));
vi.mock('@livekit/components-react', async () => {
  const { useEffect } = await import('react');
  return {
    LiveKitRoom: (props: { children?: React.ReactNode; token?: string }) => {
      live.room = props as Record<string, unknown>;
      // A room is made once per mount, with the token it mounted with.
      useEffect(() => {
        live.roomsMade.push(String(props.token));
      }, []);
      return <div data-testid="livekit-room">{props.children}</div>;
    },
    RoomAudioRenderer: () => null,
    useAudioPlayback: () => ({
      canPlayAudio: live.canPlayAudio,
      startAudio: live.startAudio,
    }),
  };
});
vi.mock('framer-motion', async () =>
  (await import('../../test/still-motion')).stillMotion(),
);
// The mirror works on a real camera track (MirrorOwnCamera.test.tsx).
vi.mock('../../components/live/MirrorOwnCamera', () => ({
  MirrorOwnCamera: () => null,
}));
vi.mock('../../components/live/CinematicStage', () => ({
  default: () => null,
}));
vi.mock('../../components/modals/ReportModal', () => ({
  default: ({ isOpen, targetId }: { isOpen: boolean; targetId: string }) => {
    // Its form is its own: gone if the dialog is made again.
    const [words, setWords] = useState('');
    return isOpen ? (
      <div data-testid="reports">
        {targetId}
        <input
          aria-label="report words"
          value={words}
          onChange={(event) => setWords(event.target.value)}
        />
      </div>
    ) : null;
  },
}));
vi.mock('../../components/live/LivePinnedComment', () => ({
  default: ({
    pinnedComment,
  }: {
    pinnedComment: { message: string } | null;
  }) => (pinnedComment ? <div>pinned: {pinnedComment.message}</div> : null),
}));
vi.mock('../../components/live/CoHostInviteBanner', () => ({
  default: ({
    invite,
    onAccepted,
    onDismiss,
  }: {
    invite: { streamId: string } | null;
    onAccepted: (token: string, streamId: string) => void;
    onDismiss: () => void;
  }) =>
    invite ? (
      <div>
        <span>invited to {invite.streamId}</span>
        <button
          type="button"
          onClick={() => onAccepted('cohost-token', 'stream-2')}
        >
          accept invite
        </button>
        <button type="button" onClick={onDismiss}>
          dismiss invite
        </button>
      </div>
    ) : null,
}));
vi.mock('../../components/live/LiveQnAPanel', () => ({
  default: ({
    isOpen,
    onClose,
    questions,
    onAskQuestion,
  }: {
    isOpen: boolean;
    onClose: () => void;
    questions: { id: string; question: string }[];
    onAskQuestion: (question: string) => void;
  }) =>
    isOpen ? (
      <div role="dialog" aria-label="questions">
        {questions.map((q) => (
          <p key={q.id}>asked: {q.question}</p>
        ))}
        <button type="button" onClick={() => onAskQuestion('Where next?')}>
          ask
        </button>
        <button type="button" onClick={onClose}>
          close questions
        </button>
      </div>
    ) : null,
}));
vi.mock('../../services/api', () => ({
  apiClient: { get: vi.fn(), post: vi.fn() },
}));
vi.mock('../../stores/socketStore', () => ({
  useSocketStore: {
    getState: () => ({ socket: live.hasSocket ? live.socket : null }),
  },
}));
vi.mock('react-hot-toast', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));
vi.mock('react-router-dom', async (original) => ({
  ...(await original<typeof import('react-router-dom')>()),
  useNavigate: () => live.navigate,
}));

const fire = (name: string, data?: unknown) =>
  act(() => (live.handlers.get(name) as Handler)(data));

const openReport = () => {
  fireEvent.click(screen.getByRole('button', { name: 'More options' }));
  fireEvent.click(screen.getByRole('button', { name: 'Report' }));
};

/** What the server answers about the live from now on. */
const answerLive = (extra: object = {}) =>
  vi.mocked(apiClient.get).mockImplementation((url: string) =>
    Promise.resolve(
      String(url).includes('/live/join/')
        ? { data: { token: 'lk-token' } }
        : {
            data: {
              title: 'Night set',
              host: { profile: { username: 'alice' } },
              ...extra,
            },
          },
    ),
  );

async function watch(path = '/live/stream-1', extra: object = {}) {
  answerLive(extra);
  const view = renderWithProviders(
    <Routes>
      <Route path="/live/:streamId" element={<LiveViewer />} />
    </Routes>,
    { routerProps: { initialEntries: [path], useTransitions: false } },
  );
  await screen.findByTestId('livekit-room');
  // The listeners are attached in the same step as the two requests.
  // Fifteen events of the live, and the new connection that joins it again.
  if (live.hasSocket) await waitFor(() => expect(live.handlers.size).toBe(16));
  return view;
}

const comment = () =>
  screen.getByRole('textbox', { name: 'Write a comment...' });

describe('LiveViewer on the live connection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    live.handlers.clear();
    live.roomsMade = [];
    live.hasSocket = true;
    live.canPlayAudio = true;
    useAuthStore.setState({
      profile: { username: 'me', avatar: 'me.jpg' } as never,
    });
  });
  afterEach(() => vi.useRealTimers());

  it('joins the live, watching without camera or microphone, and leaves it on the way out', async () => {
    const { unmount } = await watch();

    expect(apiClient.get).toHaveBeenCalledWith('/live/stream-1');
    expect(apiClient.get).toHaveBeenCalledWith('/live/join/stream-1');
    expect(live.socket.emit).toHaveBeenCalledWith('live:join', {
      streamId: 'stream-1',
    });
    expect(live.room).toMatchObject({
      // The very same object each time, or the room would be made again.
      options: LIVE_ROOM,
      token: 'lk-token',
      video: false,
      audio: false,
    });
    const listened = [...live.handlers.keys()];
    expect(listened).toHaveLength(16);
    expect(listened).toContain('connect');

    unmount();

    expect(live.socket.emit).toHaveBeenCalledWith('live:leave', {
      streamId: 'stream-1',
    });
    expect(live.socket.off.mock.calls.map(([name]) => name).sort()).toEqual(
      listened.sort(),
    );
  });

  it('still shows the live with no connection for the chat', async () => {
    live.hasSocket = false;
    await watch();

    expect(live.socket.emit).not.toHaveBeenCalled();
    fireEvent.change(comment(), { target: { value: 'hello' } });
    fireEvent.submit(comment());
    fireEvent.click(screen.getByRole('button', { name: 'Send 🔥' }));
    expect(live.socket.emit).not.toHaveBeenCalled();
  });

  it('shows how many people are watching, ignoring a count that is not a number', async () => {
    await watch();
    expect(screen.getByText('1')).toBeInTheDocument();

    fire('live:viewer_count_update', { viewerCount: 328 });
    expect(screen.getByText('328')).toBeInTheDocument();

    fire('live:viewer_count_update', { viewerCount: 'many' });
    fire('live:viewer_count_update', undefined);
    expect(screen.getByText('328')).toBeInTheDocument();
  });

  it('shows the comments as they arrive and keeps the last fifty', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    await watch();

    fire('live:chat_message', {
      id: 'm0',
      profile: { id: 'bob-id', username: 'bob', avatar: null },
      timestamp: '2026-11-04T00:00:00.000Z',
      message: 'first!',
    });
    expect(screen.getByText('bob')).toBeInTheDocument();
    expect(screen.getByText('first!')).toBeInTheDocument();

    for (let i = 1; i <= 50; i++) {
      fire('live:chat_message', {
        id: `m${i}`,
        profile: { id: 'bob-id', username: 'bob', avatar: null },
        timestamp: '2026-11-04T00:00:00.000Z',
        message: `line ${i}`,
      });
    }
    expect(screen.queryByText('first!')).not.toBeInTheDocument();
    expect(screen.getByText('line 1')).toBeInTheDocument();
    expect(screen.getByText('line 50')).toBeInTheDocument();
  });

  it('shows the pinned comment and the invitation, and takes them away', async () => {
    await watch();

    fire('live:comment_pinned', { message: 'Read the rules' });
    expect(screen.getByText('pinned: Read the rules')).toBeInTheDocument();
    fire('live:comment_unpinned');
    expect(screen.queryByText(/pinned:/)).not.toBeInTheDocument();

    fire('live:guest_invite', { streamId: 'stream-1', host: {} });
    fireEvent.click(screen.getByRole('button', { name: 'dismiss invite' }));
    expect(screen.queryByText(/invited to/)).not.toBeInTheDocument();
  });

  it('takes a comment the host deleted off the screen, the pinned one too', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    await watch();
    for (const [id, message] of [
      ['m1', 'stays'],
      ['m2', 'goes'],
    ]) {
      fire('live:chat_message', {
        id,
        message,
        profile: { id: 'bob-id', username: 'bob', avatar: null },
        timestamp: '2026-11-04T00:00:00.000Z',
      });
    }
    fire('live:comment_pinned', { commentId: 'm2', message: 'goes' });

    fire('live:comment_deleted', { streamId: 'stream-1', commentId: 'm2' });

    expect(screen.queryByText(/goes/)).not.toBeInTheDocument();
    expect(screen.getByText('stays')).toBeInTheDocument();

    // Another comment deleted leaves the pinned one where it is.
    fire('live:comment_pinned', { commentId: 'm1', message: 'stays' });
    fire('live:comment_deleted', { streamId: 'stream-1', commentId: 'm9' });
    expect(screen.getByText('pinned: stays')).toBeInTheDocument();
  });

  it('offers to turn on the sound the browser keeps off', async () => {
    live.canPlayAudio = false;
    await watch();

    fireEvent.click(
      screen.getByRole('button', { name: 'Tap to turn on the sound' }),
    );

    expect(live.startAudio).toHaveBeenCalledTimes(1);
  });

  describe('an invitation to be a guest', () => {
    const invited = { invitation: { invitedAt: '2026-11-04T00:00:00.000Z' } };
    const banner = () => screen.queryByText('invited to stream-1');

    it('shows on opening the live, sent while its screen was not open', async () => {
      await watch('/live/stream-1', invited);

      expect(banner()).toBeInTheDocument();
    });

    it('shows after a new connection, and goes if it was taken back meanwhile', async () => {
      await watch();
      expect(banner()).not.toBeInTheDocument();

      answerLive(invited);
      fire('connect');
      await waitFor(() => expect(banner()).toBeInTheDocument());

      answerLive({ invitation: null });
      fire('connect');
      await waitFor(() => expect(banner()).not.toBeInTheDocument());
    });

    it('goes when the host takes it back, and only that one', async () => {
      await watch('/live/stream-1', invited);

      fire('live:guest_invite_withdrawn', { streamId: 'stream-2' });
      expect(banner()).toBeInTheDocument();
      fire('live:guest_invite_withdrawn', { streamId: 'stream-1' });
      expect(banner()).not.toBeInTheDocument();
    });

    it('goes when it is accepted on another device', async () => {
      useAuthStore.setState({
        profile: { id: 'me-id', username: 'me' } as never,
      });
      await watch('/live/stream-1', invited);

      fire('live:guests_changed', {
        guests: [{ profileId: 'eve-id', username: 'eve', status: 'ON_AIR' }],
      });
      expect(banner()).toBeInTheDocument();
      fire('live:guests_changed', {
        guests: [{ profileId: 'me-id', username: 'me', status: 'ON_AIR' }],
      });
      expect(banner()).not.toBeInTheDocument();
    });

    it('is not brought back by an answer asked for before it was taken back', async () => {
      await watch();
      let answer: (value: unknown) => void = () => undefined;
      vi.mocked(apiClient.get).mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        }) as never,
      );
      fire('connect');
      fire('live:guest_invite', { streamId: 'stream-1', host: {} });
      fire('live:guest_invite_withdrawn', { streamId: 'stream-1' });

      await act(async () => answer({ data: invited }));

      expect(banner()).not.toBeInTheDocument();
    });

    it('is not brought back by an answer that arrives after a newer one', async () => {
      await watch();
      const answers: ((value: unknown) => void)[] = [];
      vi.mocked(apiClient.get).mockImplementation(
        () => new Promise((resolve) => answers.push(resolve)) as never,
      );
      fire('connect');
      fire('connect');

      await act(async () => answers[1]({ data: { invitation: null } }));
      await act(async () => answers[0]({ data: invited }));

      expect(banner()).not.toBeInTheDocument();
    });

    it('shows though the one of another live is taken back while the live answers', async () => {
      await watch();
      let answer: (value: unknown) => void = () => undefined;
      vi.mocked(apiClient.get).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }) as never,
      );
      fire('connect');
      // Nothing else is answered: what shows comes from that one.
      vi.mocked(apiClient.get).mockReturnValue(new Promise(() => {}) as never);
      fire('live:guest_invite_withdrawn', { streamId: 'stream-2' });

      await act(async () => answer({ data: invited }));

      expect(banner()).toBeInTheDocument();
    });

    it('shows once the one of another live, which covered it, is taken back', async () => {
      await watch('/live/stream-1', invited);
      fire('live:guest_invite', { streamId: 'stream-2', host: {} });
      expect(banner()).not.toBeInTheDocument();

      fire('live:guest_invite_withdrawn', { streamId: 'stream-2' });

      await waitFor(() => expect(banner()).toBeInTheDocument());
    });

    it('taken back from someone only watching leaves their video as it is', async () => {
      await watch('/live/stream-1', invited);
      vi.mocked(apiClient.get).mockClear();

      fire('live:guest_removed', { streamId: 'stream-1' });

      expect(banner()).not.toBeInTheDocument();
      expect(apiClient.get).not.toHaveBeenCalled();
    });
  });

  it('puts the question the host chose over the video, and takes it away', async () => {
    await watch();

    fire('live:question_highlighted', {
      id: 'q1',
      username: 'carol',
      question: 'What camera?',
    });
    expect(screen.getByText('What camera?')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'carol' })).toBeInTheDocument();

    fire('live:question_cleared');
    expect(screen.queryByText('What camera?')).not.toBeInTheDocument();
  });

  it('floats a reaction for two seconds for each heart and reaction', async () => {
    const { container } = await watch();
    // From here on: the two seconds a reaction floats are stepped by hand.
    vi.useFakeTimers();
    const floating = () =>
      [...container.querySelectorAll('.text-3xl')].map((el) => el.textContent);

    fire('live:reaction_received', { reaction: '🚀' });
    fire('live:reaction_received', {});
    fire('live:heart_received', { reaction: '👏' });
    fire('live:heart_received', undefined);
    expect(floating()).toEqual(['🚀', '🔥', '👏', '']);
    expect(container.querySelectorAll('.text-3xl svg')).toHaveLength(1);

    act(() => vi.advanceTimersByTime(2000));
    expect(floating()).toEqual([]);
  });

  describe('taking part', () => {
    it('sends a comment and empties the field', async () => {
      await watch();

      fireEvent.change(comment(), { target: { value: 'hello there' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send comment' }));

      expect(live.socket.emit).toHaveBeenCalledWith('live:chat', {
        streamId: 'stream-1',
        message: 'hello there',
      });
      expect(comment()).toHaveValue('');
    });

    it('does not send an empty comment', async () => {
      await watch();
      live.socket.emit.mockClear();

      fireEvent.change(comment(), { target: { value: '   ' } });
      fireEvent.submit(comment());

      expect(live.socket.emit).not.toHaveBeenCalled();
    });

    it('sends the reaction that is pressed', async () => {
      await watch();

      fireEvent.click(screen.getByRole('button', { name: 'Send 🚀' }));

      expect(live.socket.emit).toHaveBeenCalledWith('live:send_reaction', {
        streamId: 'stream-1',
        reaction: '🚀',
      });
    });

    it('sends a heart on a double tap of the video', async () => {
      await watch();
      live.socket.emit.mockClear();

      fireEvent.doubleClick(screen.getByTestId('live-video'));

      expect(live.socket.emit).toHaveBeenCalledWith('live:send_reaction', {
        streamId: 'stream-1',
        reaction: '❤️',
      });
    });

    it.each([
      [
        'a reaction button',
        () => screen.getByRole('button', { name: 'Send 🔥' }),
      ],
      ['the comment field', () => comment()],
      ['the close button', () => screen.getByRole('button', { name: 'Close' })],
    ])('sends no heart on a double tap of %s', async (_what, control) => {
      await watch();
      live.socket.emit.mockClear();

      fireEvent.doubleClick(control());

      expect(live.socket.emit).not.toHaveBeenCalled();
    });

    it('lists the questions asked and sends one with the name and picture of the person', async () => {
      await watch();
      fire('live:question_asked', { id: 'q1', question: 'Older one' });
      fire('live:question_asked', { id: 'q2', question: 'Newer one' });

      fireEvent.click(screen.getByRole('button', { name: 'Questions' }));
      expect(
        screen.getAllByText(/^asked:/).map((el) => el.textContent),
      ).toEqual(['asked: Newer one', 'asked: Older one']);

      fireEvent.click(screen.getByRole('button', { name: 'ask' }));

      expect(live.socket.emit).toHaveBeenCalledWith('live:ask_question', {
        streamId: 'stream-1',
        question: 'Where next?',
        username: 'me',
        avatar: 'me.jpg',
      });
      expect(
        screen.queryByRole('dialog', { name: 'questions' }),
      ).not.toBeInTheDocument();
    });

    it('asks as anonymous for a person with no name, and can close the panel without asking', async () => {
      useAuthStore.setState({ profile: { username: '  ' } as never });
      await watch();

      fireEvent.click(screen.getByRole('button', { name: 'Questions' }));
      fireEvent.click(screen.getByRole('button', { name: 'close questions' }));
      expect(
        screen.queryByRole('dialog', { name: 'questions' }),
      ).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Questions' }));
      fireEvent.click(screen.getByRole('button', { name: 'ask' }));
      expect(live.socket.emit).toHaveBeenCalledWith(
        'live:ask_question',
        expect.objectContaining({ username: 'Viewer', avatar: undefined }),
      );
    });
  });

  it('reports the live on the screen, also once a guest in another', async () => {
    await watch();
    openReport();
    expect(screen.getByTestId('reports')).toHaveTextContent('stream-1');
    fire('live:guest_invite', { streamId: 'stream-2', host: {} });
    fireEvent.click(screen.getByRole('button', { name: 'accept invite' }));
    // The one being written stays of the live it was opened in.
    expect(screen.getByTestId('reports')).toHaveTextContent('stream-1');
    openReport();
    expect(screen.getByTestId('reports')).toHaveTextContent('stream-2');
  });

  it('goes on air with camera and microphone when an invitation to co-host is accepted', async () => {
    await watch();
    fire('live:guest_invite', { streamId: 'stream-2', host: {} });

    fireEvent.click(screen.getByRole('button', { name: 'accept invite' }));

    expect(live.room).toMatchObject({
      token: 'cohost-token',
      video: true,
      audio: true,
    });
    expect(screen.queryByText(/invited to/)).not.toBeInTheDocument();

    fireEvent.change(comment(), { target: { value: 'hi' } });
    fireEvent.submit(comment());
    expect(live.socket.emit).toHaveBeenCalledWith('live:chat', {
      streamId: 'stream-2',
      message: 'hi',
    });
  });

  it('back to watching when taken off air, with a token asked for again', async () => {
    await watch();
    fire('live:guest_invite', { streamId: 'stream-2', host: {} });
    fireEvent.click(screen.getByRole('button', { name: 'accept invite' }));
    expect(live.room).toMatchObject({ token: 'cohost-token', video: true });

    vi.mocked(apiClient.get).mockClear();
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { token: 'fresh-viewer-token' },
    });
    fire('live:guest_removed', { streamId: 'stream-2' });

    await waitFor(() =>
      expect(live.room).toMatchObject({
        token: 'fresh-viewer-token',
        video: false,
        audio: false,
      }),
    );
    // Not the token it had before going on air.
    expect(apiClient.get).toHaveBeenCalledWith('/live/join/stream-1');
  });

  it('goes on air in a new room with the co-host token, not the viewer room', async () => {
    await watch();
    fire('live:guest_invite', { streamId: 'stream-2', host: {} });
    fireEvent.click(screen.getByRole('button', { name: 'accept invite' }));

    await waitFor(() =>
      expect(live.roomsMade).toEqual(['lk-token', 'cohost-token']),
    );
  });

  it('taken off air, told first: the disconnection that follows is not a lost connection', async () => {
    await watch();
    fire('live:guest_invite', { streamId: 'stream-2', host: {} });
    fireEvent.click(screen.getByRole('button', { name: 'accept invite' }));
    const onAir = live.room;

    let answer: (value: unknown) => void = () => undefined;
    vi.mocked(apiClient.get).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }) as never,
    );
    fire('live:guest_removed', { streamId: 'stream-2' });
    act(() => (onAir.onDisconnected as () => void)());
    await act(async () => answer({ data: { token: 'fresh-viewer-token' } }));

    await waitFor(() =>
      expect(live.room).toMatchObject({ token: 'fresh-viewer-token' }),
    );
    expect(live.navigate).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('taken off air, disconnected before being told: the server says so and it goes back to watching', async () => {
    useAuthStore.setState({
      profile: { id: 'me-id', username: 'me', avatar: 'me.jpg' } as never,
    });
    await watch();
    fire('live:guest_invite', { streamId: 'stream-2', host: {} });
    fireEvent.click(screen.getByRole('button', { name: 'accept invite' }));

    vi.mocked(apiClient.get).mockImplementation(
      (url: string) =>
        Promise.resolve(
          String(url).includes('/live/join/')
            ? { data: { token: 'fresh-viewer-token' } }
            : { data: { status: 'LIVE', guests: [] } },
        ) as never,
    );
    act(() => (live.room.onDisconnected as () => void)());

    await waitFor(() =>
      expect(live.room).toMatchObject({
        token: 'fresh-viewer-token',
        video: false,
      }),
    );
    expect(apiClient.get).toHaveBeenCalledWith('/live/stream-2');
    expect(live.navigate).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('still on air as co-host when disconnected: a lost connection', async () => {
    useAuthStore.setState({
      profile: { id: 'me-id', username: 'me', avatar: 'me.jpg' } as never,
    });
    await watch();
    fire('live:guest_invite', { streamId: 'stream-2', host: {} });
    fireEvent.click(screen.getByRole('button', { name: 'accept invite' }));

    vi.mocked(apiClient.get).mockResolvedValue({
      data: {
        status: 'LIVE',
        guests: [{ profileId: 'me-id', status: 'ON_AIR' }],
      },
    });
    act(() => (live.room.onDisconnected as () => void)());

    await waitFor(() => expect(live.navigate).toHaveBeenCalledWith(-1));
  });

  it('says the live ended when taken off air from a live that is over', async () => {
    await watch();
    fire('live:guest_invite', { streamId: 'stream-2', host: {} });
    fireEvent.click(screen.getByRole('button', { name: 'accept invite' }));

    vi.mocked(apiClient.get).mockRejectedValue({
      response: { status: 404, data: { errorCode: 'STREAM_NOT_FOUND' } },
    });
    fire('live:guest_removed', { streamId: 'stream-2' });

    await waitFor(() =>
      expect(screen.queryByTestId('livekit-room')).not.toBeInTheDocument(),
    );
  });

  it('a guest on air leaves the live and goes back to watching it', async () => {
    await watch();
    fire('live:guest_invite', { streamId: 'stream-2', host: {} });
    fireEvent.click(screen.getByRole('button', { name: 'accept invite' }));
    vi.mocked(apiClient.post).mockResolvedValue({ data: {} });
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { token: 'fresh-viewer-token' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Leave the live' }));

    await waitFor(() =>
      expect(live.room).toMatchObject({
        token: 'fresh-viewer-token',
        video: false,
      }),
    );
    // The live it was on air in, not the one it was watching.
    expect(apiClient.post).toHaveBeenCalledWith('/live/stream-2/guests/leave');
  });

  it('on air in one live, stays there when taken off another', async () => {
    await watch();
    fire('live:guest_invite', { streamId: 'stream-2', host: {} });
    fireEvent.click(screen.getByRole('button', { name: 'accept invite' }));
    vi.mocked(apiClient.get).mockClear();

    fire('live:guest_removed', { streamId: 'stream-3' });

    expect(apiClient.get).not.toHaveBeenCalled();
    expect(live.room).toMatchObject({ token: 'cohost-token', video: true });
  });

  it('takes nothing that is said of another live', async () => {
    await watch();
    fire('live:viewer_count_update', { streamId: 'stream-1', viewerCount: 12 });
    fire('live:comment_pinned', { commentId: 'c1', message: 'Welcome' });

    fire('live:viewer_count_update', { streamId: 'stream-2', viewerCount: 90 });
    fire('live:comment_unpinned', { streamId: 'stream-2' });

    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.queryByText('90')).not.toBeInTheDocument();
    expect(screen.getByText('pinned: Welcome')).toBeInTheDocument();
  });

  it('starts another live with nothing of the one before', async () => {
    answerLive();
    renderWithProviders(
      <>
        <Link to="/live/stream-2">another live</Link>
        <Routes>
          <Route path="/live/:streamId" element={<LiveViewer />} />
        </Routes>
      </>,
      {
        routerProps: {
          initialEntries: ['/live/stream-1'],
          useTransitions: false,
        },
      },
    );
    await screen.findByTestId('livekit-room');
    fire('live:comment_pinned', { commentId: 'c1', message: 'Welcome' });
    expect(screen.getByText('pinned: Welcome')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: 'another live' }));

    await screen.findByTestId('livekit-room');
    expect(live.socket.emit).toHaveBeenCalledWith('live:join', {
      streamId: 'stream-2',
    });
    expect(screen.queryByText('pinned: Welcome')).not.toBeInTheDocument();
  });

  it('does not show a comment again when its pin arrives after it was deleted', async () => {
    await watch();
    fire('live:comment_deleted', { commentId: 'c1' });
    fire('live:comment_pinned', { commentId: 'c1', message: 'Gone' });
    expect(screen.queryByText('pinned: Gone')).not.toBeInTheDocument();

    fire('live:comment_pinned', { commentId: 'c2', message: 'Still here' });
    expect(screen.getByText('pinned: Still here')).toBeInTheDocument();
  });

  it('leaves, with a notice, a live that is no longer theirs to watch', async () => {
    await watch();

    fire('live:unavailable', { streamId: 'another-live' });
    expect(live.navigate).not.toHaveBeenCalled();

    fire('live:unavailable', { streamId: 'stream-1' });
    expect(toast).toHaveBeenCalledWith(
      'This live is no longer available to you.',
    );
    // Once, however many times it is told: each would be one screen more.
    fire('live:unavailable', { streamId: 'stream-1' });
    expect(live.navigate).toHaveBeenCalledExactlyOnceWith(-1);
  });

  it('offers no way to leave the air to someone only watching', async () => {
    await watch();
    expect(
      screen.queryByRole('button', { name: 'Leave the live' }),
    ).not.toBeInTheDocument();
  });

  it('leaves from the close button', async () => {
    await watch();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(live.navigate).toHaveBeenCalledWith(-1);
  });

  it('says the connection was lost and leaves while the live is still on', async () => {
    await watch();

    await act(async () => (live.room.onDisconnected as () => void)());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(expect.any(String)),
    );
    expect(live.navigate).toHaveBeenCalledWith(-1);
  });

  it('shows that the live has ended, and leaves nobody thinking the connection failed', async () => {
    await watch();
    vi.mocked(apiClient.get).mockResolvedValue({
      data: {
        status: 'ENDED',
        title: 'Night set',
        host: { profile: { username: 'alice' } },
      },
    } as never);

    await act(async () => (live.room.onDisconnected as () => void)());

    expect(
      await screen.findByRole('heading', { name: 'This live has ended' }),
    ).toBeInTheDocument();
    expect(screen.getByText('@alice is no longer live.')).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'See their profile' }));
    expect(live.navigate).toHaveBeenCalledWith('/alice');
    fireEvent.click(screen.getByRole('button', { name: 'Report' }));
    expect(screen.getByTestId('reports')).toHaveTextContent('stream-1');
  });

  it('names the host of the live that ended, also of one they were a guest in', async () => {
    await watch();
    fire('live:guest_invite', { streamId: 'stream-2', host: {} });
    fireEvent.click(screen.getByRole('button', { name: 'accept invite' }));
    await waitFor(() => expect(live.room).toMatchObject({ video: true }));
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { status: 'ENDED', host: { profile: { username: 'bruno' } } },
    } as never);
    await act(async () => (live.room.onDisconnected as () => void)());

    expect(
      await screen.findByText('@bruno is no longer live.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Report' }));
    expect(screen.getByTestId('reports')).toHaveTextContent('stream-2');
  });

  it('keeps a report being written when the live ends', async () => {
    await watch();
    openReport();
    fireEvent.change(screen.getByLabelText('report words'), {
      target: { value: 'What happened' },
    });
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { status: 'ENDED', host: { profile: { username: 'alice' } } },
    } as never);
    await act(async () => (live.room.onDisconnected as () => void)());

    await screen.findByRole('heading', { name: 'This live has ended' });
    expect(screen.getByTestId('reports')).toHaveTextContent('stream-1');
    expect(screen.getByLabelText('report words')).toHaveValue('What happened');
  });
});
