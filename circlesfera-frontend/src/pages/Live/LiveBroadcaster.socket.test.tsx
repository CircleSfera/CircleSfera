import {
  DEFAULT_LIVE_AUDIENCE,
  LIVE_TITLE_MAX_LENGTH,
} from '@circlesfera/shared';
import {
  act,
  configure,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { toast } from 'react-hot-toast';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRecordingLost } from '../../hooks/useRecordingLost';
import { apiClient } from '../../services/api';
import { renderWithProviders } from '../../test/test-utils';
import { LIVE_ROOM } from '../../utils/liveRoom';
import LiveBroadcaster from './LiveBroadcaster';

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
    navigate: vi.fn(),
  };
});

vi.mock('@livekit/components-styles', () => ({}));
vi.mock('@livekit/components-react', () => ({
  LiveKitRoom: (props: { children?: React.ReactNode }) => {
    live.room = props as Record<string, unknown>;
    return <div data-testid="livekit-room">{props.children}</div>;
  },
  RoomAudioRenderer: () => null,
  useLocalParticipant: () => ({
    localParticipant: {
      setCameraEnabled: vi.fn(),
      setMicrophoneEnabled: vi.fn(),
      getTrackPublication: vi.fn(),
    },
    isCameraEnabled: true,
    isMicrophoneEnabled: true,
  }),
}));
// The mirror works on a real camera track (MirrorOwnCamera.test.tsx).
vi.mock('../../components/live/MirrorOwnCamera', () => ({
  MirrorOwnCamera: () => null,
}));
vi.mock('../../components/live/CinematicStage', () => ({
  default: () => null,
}));
vi.mock('../../components/live/LiveQnAPanel', () => ({
  default: ({
    isOpen,
    onClose,
    questions,
    onHighlightQuestion,
    onClearHighlight,
  }: {
    isOpen: boolean;
    onClose: () => void;
    questions: { id: string; question: string }[];
    onHighlightQuestion: (q: unknown) => void;
    onClearHighlight: () => void;
  }) =>
    isOpen ? (
      <div role="dialog" aria-label="questions">
        {questions.map((q) => (
          <button
            key={q.id}
            type="button"
            onClick={() => onHighlightQuestion(q)}
          >
            project {q.question}
          </button>
        ))}
        <button type="button" onClick={onClearHighlight}>
          clear projected
        </button>
        <button type="button" onClick={onClose}>
          close questions
        </button>
      </div>
    ) : null,
}));
vi.mock('react-hot-toast', () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));
vi.mock('../../services/api', () => ({ apiClient: { post: vi.fn() } }));
vi.mock('../../hooks/useRecordingLost', () => ({ useRecordingLost: vi.fn() }));
vi.mock('../../stores/socketStore', () => ({
  useSocketStore: {
    getState: () => ({ socket: live.hasSocket ? live.socket : null }),
  },
}));
vi.mock('../../services/live', () => ({
  liveApi: {
    inviteGuest: vi.fn(),
    removeGuest: vi.fn(),
    getStream: vi.fn().mockResolvedValue({ guests: [] }),
  },
}));
vi.mock('../../services/profile.service', () => ({
  profileApi: {
    getProfile: vi.fn().mockResolvedValue({ data: { id: 'p2' } }),
  },
}));
vi.mock('react-router-dom', async (original) => ({
  ...(await original<typeof import('react-router-dom')>()),
  useNavigate: () => live.navigate,
}));

const fire = (name: string, data?: unknown) =>
  act(() => (live.handlers.get(name) as Handler)(data));
const ended = () =>
  vi.mocked(apiClient.post).mock.calls.filter(([url]) => url === '/live/end');

/** Fills the title, starts the live and waits for the live screen. */
async function goLive(title = '') {
  vi.mocked(apiClient.post).mockImplementation((url: string) =>
    Promise.resolve(
      url === '/live/start'
        ? {
            data: {
              token: 'lk-token',
              stream: { id: 'stream-1' },
              recording: 'RECORDING',
            },
          }
        : { data: {} },
    ),
  );
  const view = renderWithProviders(<LiveBroadcaster />);
  if (title) {
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Title of the live' }),
      {
        target: { value: title },
      },
    );
  }
  fireEvent.click(screen.getByRole('button', { name: 'Go live' }));
  await screen.findByRole('button', { name: 'End livestream' });
  // The screen is drawn a moment before it starts listening to the room.
  // Eleven events of the live, and the new connection that joins it again.
  if (live.hasSocket) await waitFor(() => expect(live.handlers.size).toBe(12));
  return view;
}

async function askToEndLive() {
  fireEvent.click(screen.getByRole('button', { name: 'End livestream' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'End livestream' }),
  );
}

async function endLive() {
  await askToEndLive();
  await screen.findByText('Your live has ended');
}

const comment = () =>
  screen.getByRole('textbox', { name: 'Write a comment...' });
const say = (id: string, username: string, message: string) =>
  fire('live:chat_message', {
    id,
    profile: { id: `${username}-id`, username, avatar: `${username}.jpg` },
    timestamp: '2026-11-04T00:00:00.000Z',
    message,
  });

describe('LiveBroadcaster on the live connection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    live.handlers.clear();
    live.hasSocket = true;
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => vi.useRealTimers());

  it('starts with the title typed, or the default one, on camera and microphone', async () => {
    const first = await goLive('  Sunset set  ');
    expect(apiClient.post).toHaveBeenCalledWith('/live/start', {
      title: 'Sunset set',
      audience: DEFAULT_LIVE_AUDIENCE,
    });
    expect(live.room).toMatchObject({
      // The very same object each time, or the room would be made again.
      options: LIVE_ROOM,
      token: 'lk-token',
      video: true,
      audio: true,
    });
    expect(live.socket.emit).toHaveBeenCalledWith('live:join', {
      streamId: 'stream-1',
    });
    first.unmount();

    vi.clearAllMocks();
    await goLive();
    expect(apiClient.post).toHaveBeenCalledWith('/live/start', {
      title: 'My Live Stream',
      audience: DEFAULT_LIVE_AUDIENCE,
    });
  });

  it('joins the room of the live again on a new connection', async () => {
    await goLive();
    live.socket.emit.mockClear();

    fire('connect');

    expect(live.socket.emit).toHaveBeenCalledWith('live:join', {
      streamId: 'stream-1',
    });
  });

  it('goes live for the audience chosen, telling what each one means', async () => {
    renderWithProviders(<LiveBroadcaster />);
    const everyone = screen.getByRole('button', { name: 'Everyone' });
    expect(everyone).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Practice' }));
    expect(screen.getByRole('button', { name: 'Practice' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(everyone).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText(/not recorded/)).toBeInTheDocument();

    vi.mocked(apiClient.post).mockResolvedValue({
      data: { token: 'lk-token', stream: { id: 'stream-1' } },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Go live' }));
    await screen.findByRole('button', { name: 'End livestream' });
    expect(apiClient.post).toHaveBeenCalledWith('/live/start', {
      title: 'My Live Stream',
      audience: 'PRACTICE',
    });
  });

  it('keeps the title within the length the server takes', () => {
    renderWithProviders(<LiveBroadcaster />);
    expect(
      screen.getByRole('textbox', { name: 'Title of the live' }),
    ).toHaveAttribute('maxLength', String(LIVE_TITLE_MAX_LENGTH));
  });

  it('leaves the set-up screen from its close button', () => {
    renderWithProviders(<LiveBroadcaster />);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(live.navigate).toHaveBeenCalledWith(-1);
  });

  it('shows how many are watching as the server counts them, without the host', async () => {
    await goLive();

    fire('live:viewer_count_update', { streamId: 'stream-1', viewerCount: 41 });
    expect(screen.getByText('41')).toBeInTheDocument();

    fire('live:viewer_count_update', { streamId: 'stream-1', viewerCount: 0 });
    expect(screen.getByText('0')).toBeInTheDocument();

    // The number of a live just left.
    fire('live:viewer_count_update', { streamId: 'before', viewerCount: 90 });
    expect(screen.getByText('0')).toBeInTheDocument();
  });

  describe('reactions of the people watching', () => {
    it('floats each one for two seconds, whichever way it arrives', async () => {
      const { container } = await goLive();
      // From here on: the two seconds a reaction floats are stepped by hand.
      vi.useFakeTimers();
      const floating = () => container.querySelectorAll('.animate-float-up');

      fire('live:reaction_received', { reaction: '❤️' });
      fire('live:reaction_received', { reaction: '🚀' });
      fire('live:reaction_received', { reaction: '🔥' });
      fire('live:heart_received', { reaction: '❤️' });

      expect(floating()).toHaveLength(4);
      expect([...floating()].map((el) => el.textContent)).toEqual([
        '',
        '🚀',
        '🔥',
        '',
      ]);
      expect(container.querySelectorAll('.animate-float-up svg')).toHaveLength(
        2,
      );

      act(() => vi.advanceTimersByTime(2000));
      expect(floating()).toHaveLength(0);
    });

    it('leaves no reaction waiting to float away once the host has left', async () => {
      const { unmount } = await goLive();
      vi.useFakeTimers();
      const before = vi.getTimerCount();

      fire('live:reaction_received', { reaction: '❤️' });
      fire('live:heart_received', { reaction: '❤️' });
      expect(vi.getTimerCount()).toBe(before + 2);

      unmount();
      expect(vi.getTimerCount()).toBeLessThanOrEqual(before);
    });

    it('counts the hearts, and only the hearts, as likes in the summary', async () => {
      await goLive();
      fire('live:viewer_count_update', {
        streamId: 'stream-1',
        viewerCount: 13,
      });
      fire('live:viewer_count_update', {
        streamId: 'stream-1',
        viewerCount: 9,
      });
      fire('live:reaction_received', { reaction: '❤️' });
      fire('live:reaction_received', { reaction: '❤️' });
      fire('live:heart_received', { reaction: '❤️' });
      fire('live:reaction_received', { reaction: '👏' });

      await endLive();

      const figure = (label: string) =>
        screen.getByText(label).previousElementSibling?.textContent;
      expect(figure('Likes')).toBe('3');
      expect(figure('Most watching at once')).toBe('13');
    });
  });

  it('sends a heart on a double tap of the video, not of a control', async () => {
    await goLive();
    live.socket.emit.mockClear();

    fireEvent.doubleClick(
      screen.getByRole('button', { name: 'End livestream' }),
    );
    fireEvent.doubleClick(comment());
    expect(live.socket.emit).not.toHaveBeenCalled();

    fireEvent.doubleClick(screen.getByTestId('live-video'));
    expect(live.socket.emit).toHaveBeenCalledWith('live:heart', {
      streamId: 'stream-1',
    });
  });

  describe('the comments', () => {
    it('shows them as they arrive, keeps the last fifty and sends the host’s own', async () => {
      await goLive();
      say('m0', 'bob', 'first!');
      for (let i = 1; i <= 50; i++) say(`m${i}`, 'bob', `line ${i}`);
      expect(screen.queryByText('first!')).not.toBeInTheDocument();
      expect(screen.getByText('line 50')).toBeInTheDocument();

      // Nothing to send yet: the row offers what the host can do instead.
      expect(
        screen.queryByRole('button', { name: 'Send comment' }),
      ).not.toBeInTheDocument();
      fireEvent.change(comment(), { target: { value: 'welcome' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send comment' }));

      expect(live.socket.emit).toHaveBeenCalledWith('live:chat', {
        streamId: 'stream-1',
        message: 'welcome',
      });
      expect(comment()).toHaveValue('');
    });

    it('does not send an empty comment', async () => {
      await goLive();
      live.socket.emit.mockClear();

      fireEvent.change(comment(), { target: { value: '  ' } });
      fireEvent.submit(comment());

      expect(live.socket.emit).not.toHaveBeenCalled();
    });

    it('pins the chosen comment for everyone and unpins it', async () => {
      await goLive();
      say('m1', 'bob', 'Great light');

      fireEvent.click(screen.getByRole('button', { name: /Great light/ }));
      expect(
        screen.getByRole('button', { name: /Great light/ }),
      ).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByRole('button', { name: 'Pin' }));

      expect(live.socket.emit).toHaveBeenCalledWith('live:pin_comment', {
        streamId: 'stream-1',
        commentId: 'm1',
        message: 'Great light',
        username: 'bob',
        avatar: 'bob.jpg',
      });
      expect(
        screen.queryByRole('button', { name: 'Pin' }),
      ).not.toBeInTheDocument();

      fire('live:comment_pinned', {
        commentId: 'm1',
        message: 'Great light',
        username: 'bob',
      });
      fireEvent.click(screen.getByRole('button', { name: 'Unpin comment' }));
      expect(live.socket.emit).toHaveBeenCalledWith('live:unpin_comment', {
        streamId: 'stream-1',
      });

      fire('live:comment_unpinned');
      expect(
        screen.queryByRole('button', { name: 'Unpin comment' }),
      ).not.toBeInTheDocument();
    });

    it('deletes a comment for everyone, at once on the host’s screen, pinned or not', async () => {
      await goLive();
      say('m1', 'eve', 'Remove me');
      fire('live:comment_pinned', {
        commentId: 'm1',
        message: 'Remove me',
        username: 'bob',
      });

      fireEvent.click(screen.getByRole('button', { name: /Remove me/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

      expect(live.socket.emit).toHaveBeenCalledWith('live:delete_comment', {
        streamId: 'stream-1',
        commentId: 'm1',
      });
      expect(screen.queryByText(/Remove me/)).not.toBeInTheDocument();
    });

    it('takes off a comment deleted from another screen, with the sheet open on it', async () => {
      await goLive();
      say('m1', 'bob', 'Keep me');
      say('m2', 'eve', 'Remove me');
      fire('live:comment_pinned', {
        commentId: 'm2',
        message: 'Remove me',
        username: 'bob',
      });
      fireEvent.click(screen.getByRole('button', { name: /Remove me/ }));

      fire('live:comment_deleted', { streamId: 'stream-1', commentId: 'm2' });

      expect(screen.queryByText(/Remove me/)).not.toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Delete' }),
      ).not.toBeInTheDocument();
      expect(screen.getByText('Keep me')).toBeInTheDocument();
    });

    it('does not show a comment again when its pin arrives after it was deleted', async () => {
      await goLive();
      fire('live:comment_deleted', { commentId: 'm1' });
      fire('live:comment_pinned', {
        commentId: 'm1',
        message: 'Remove me',
        username: 'bob',
      });
      expect(screen.queryByText(/Remove me/)).not.toBeInTheDocument();
    });

    it('takes a comment off the host’s screen, and closes its options without doing anything', async () => {
      await goLive();
      say('m1', 'bob', 'Keep me');
      say('m2', 'eve', 'Remove me');

      fireEvent.click(screen.getByRole('button', { name: /Keep me/ }));
      fireEvent.click(screen.getByRole('button', { name: /Keep me/ }));
      expect(
        screen.queryByRole('button', { name: 'Delete' }),
      ).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /Remove me/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      expect(screen.queryByText('Remove me')).not.toBeInTheDocument();
      expect(screen.getByText('Keep me')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /Keep me/ }));
      fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]);
      expect(
        screen.queryByRole('button', { name: 'Pin' }),
      ).not.toBeInTheDocument();
      expect(screen.getByText('Keep me')).toBeInTheDocument();
    });
  });

  describe('questions', () => {
    it('counts them on the button, projects the chosen one and clears it', async () => {
      await goLive();
      fire('live:question_asked', {
        id: 'q1',
        question: 'What camera?',
        username: 'carol',
      });
      fire('live:question_asked', {
        id: 'q2',
        question: 'Where next?',
        username: 'dan',
        avatar: 'dan.jpg',
      });

      fireEvent.click(
        screen.getByRole('button', { name: '2 questions, open Questions' }),
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'project Where next?' }),
      );

      expect(live.socket.emit).toHaveBeenCalledWith('live:highlight_question', {
        streamId: 'stream-1',
        questionId: 'q2',
        question: 'Where next?',
        username: 'dan',
        avatar: 'dan.jpg',
      });
      expect(
        screen.queryByRole('dialog', { name: 'questions' }),
      ).not.toBeInTheDocument();

      fire('live:question_highlighted', {
        id: 'q2',
        question: 'Where next?',
        username: 'dan',
      });
      expect(screen.getByText('Where next?')).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole('button', { name: '2 questions, open Questions' }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'clear projected' }));
      expect(live.socket.emit).toHaveBeenCalledWith('live:clear_question', {
        streamId: 'stream-1',
      });

      fire('live:question_cleared');
      expect(screen.queryByText('Where next?')).not.toBeInTheDocument();
    });

    it('opens the panel with no question yet and closes it', async () => {
      await goLive();
      fireEvent.click(screen.getByRole('button', { name: 'Questions' }));
      fireEvent.click(screen.getByRole('button', { name: 'close questions' }));
      expect(
        screen.queryByRole('dialog', { name: 'questions' }),
      ).not.toBeInTheDocument();
    });
  });

  describe('ending', () => {
    it('ends the live once, leaves the room and does not end it again on the way out', async () => {
      const { unmount } = await goLive();

      await endLive();
      expect(ended()).toHaveLength(1);
      expect(live.socket.emit).toHaveBeenCalledWith('live:leave', {
        streamId: 'stream-1',
      });

      // The video connection closes on purpose: no warning, no leaving.
      act(() => (live.room.onDisconnected as () => void)());
      expect(toast.error).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(live.navigate).toHaveBeenCalledWith(-1);

      unmount();
      expect(ended()).toHaveLength(1);
    });

    it('watches its recording on air, and no longer once it is ending', async () => {
      const watched = () => vi.mocked(useRecordingLost).mock.lastCall?.[0];
      await goLive();
      expect(watched()).toBe('stream-1');
      const answerOthers = vi.mocked(apiClient.post).getMockImplementation();
      let atEnd: string | null | undefined;
      vi.mocked(apiClient.post).mockImplementation(async (url: string) => {
        if (url === '/live/end') {
          await waitFor(() => expect(watched()).toBeNull());
          atEnd = watched();
        }
        return answerOthers?.(url) as never;
      });

      await endLive();

      expect(atEnd).toBeNull();
      expect(watched()).toBeNull();
    });

    // The server closes the video room before it answers.
    it('does not take the room closing while it ends for a lost connection', async () => {
      await goLive();
      const answerOthers = vi.mocked(apiClient.post).getMockImplementation();
      vi.mocked(apiClient.post).mockImplementation((url: string, ...rest) => {
        if (url === '/live/end') {
          (live.room.onDisconnected as () => void)();
        }
        return answerOthers?.(url, ...rest) as never;
      });

      await endLive();

      expect(ended()).toHaveLength(1);
      expect(toast.error).not.toHaveBeenCalled();
      expect(live.navigate).not.toHaveBeenCalled();
    });

    it('leaves as with any lost connection when it is lost while ending, and ending fails', async () => {
      await goLive();
      const answerOthers = vi.mocked(apiClient.post).getMockImplementation();
      let asked = 0;
      vi.mocked(apiClient.post).mockImplementation((url: string, ...rest) => {
        if (url !== '/live/end') return answerOthers?.(url, ...rest) as never;
        asked += 1;
        if (asked > 1) return Promise.resolve({ data: {} }) as never;
        (live.room.onDisconnected as () => void)();
        return Promise.reject(new Error('down')) as never;
      });

      await askToEndLive();

      await waitFor(() => expect(live.navigate).toHaveBeenCalledWith(-1));
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        'The connection to the live was lost.',
      );
      // Asked again, for its own live.
      expect(ended()).toEqual([
        ['/live/end', { streamId: 'stream-1' }],
        ['/live/end', { streamId: 'stream-1' }],
      ]);
    });

    // The first request may still fail, with no one left to try again.
    it('asks again when the host leaves before the server has answered', async () => {
      const { unmount } = await goLive();
      const answerOthers = vi.mocked(apiClient.post).getMockImplementation();
      vi.mocked(apiClient.post).mockImplementation((url: string, ...rest) =>
        url === '/live/end'
          ? (new Promise(() => {}) as never)
          : (answerOthers?.(url, ...rest) as never),
      );

      await askToEndLive();
      expect(ended()).toHaveLength(1);
      unmount();
      expect(ended()).toHaveLength(2);
    });

    it('ends the live when the host leaves the screen without ending it, naming it', async () => {
      const { unmount } = await goLive();

      unmount();

      expect(ended()).toEqual([['/live/end', { streamId: 'stream-1' }]]);
      expect(live.socket.off.mock.calls.map(([name]) => name)).toContain(
        'live:reaction_received',
      );
      expect(live.handlers.size).toBe(0);
    });

    it.each([
      ['lost while on air', 'onDisconnected'],
      ['never made', 'onError'],
    ])(
      'ends the live on the server, warns and leaves when the video connection is %s',
      async (_why, callback) => {
        const { unmount } = await goLive();

        act(() => (live.room[callback] as (error?: Error) => void)());

        // Its own live only: another device of the host may have started one.
        expect(ended()).toEqual([['/live/end', { streamId: 'stream-1' }]]);
        expect(toast.error).toHaveBeenCalledWith(
          'The connection to the live was lost.',
        );
        expect(live.navigate).toHaveBeenCalledWith(-1);

        // Leaving the screen afterwards does not end it a second time.
        unmount();
        expect(ended()).toHaveLength(1);
      },
    );
  });

  it('goes on air with no connection for the chat', async () => {
    live.hasSocket = false;
    await goLive();
    live.socket.emit.mockClear();

    fireEvent.change(comment(), { target: { value: 'hello' } });
    fireEvent.submit(comment());
    fireEvent.doubleClick(screen.getByTestId('live-video'));

    expect(live.socket.emit).not.toHaveBeenCalled();
  });
});
