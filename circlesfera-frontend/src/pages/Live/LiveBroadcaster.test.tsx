import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { i18n as I18n } from 'i18next';
import { toast } from 'react-hot-toast';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../../services/api';
import { liveApi } from '../../services/live';
import { profileApi } from '../../services/profile.service';
import {
  createTestQueryClient,
  renderWithProviders,
} from '../../test/test-utils';
import LiveBroadcaster from './LiveBroadcaster';

vi.mock('@livekit/components-styles', () => ({}));

vi.mock('@livekit/components-react', () => ({
  LiveKitRoom: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="livekit-room">{children}</div>
  ),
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
  default: () => <div data-testid="cinematic-stage" />,
}));

vi.mock('react-hot-toast', () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

vi.mock('../../services/api', () => ({
  apiClient: {
    post: vi.fn(),
  },
}));

vi.mock('../../stores/socketStore', () => ({
  useSocketStore: {
    getState: () => ({ socket: null }),
  },
}));

vi.mock('../../services/live', () => ({
  liveApi: {
    inviteGuest: vi.fn(),
    removeGuest: vi.fn(),
    getStream: vi.fn().mockResolvedValue({ guests: [] }),
    getCapacity: vi.fn(),
  },
}));

vi.mock('../../services/profile.service', () => ({
  profileApi: {
    getProfile: vi.fn(),
  },
}));

// The server lets the live start, as stream-1.
function serverStarts() {
  vi.mocked(apiClient.post).mockImplementation((url: string) => {
    if (url === '/live/start') {
      return Promise.resolve({
        data: { token: 'lk-token', stream: { id: 'stream-1' } },
      });
    }
    return Promise.resolve({ data: {} });
  });
}

async function startStream() {
  serverStarts();
  const view = renderWithProviders(<LiveBroadcaster />);
  fireEvent.click(
    screen.getByRole('button', {
      name: view.i18n!.t('live.start_button'),
    }),
  );
  await waitFor(() => {
    expect(
      screen.getByRole('button', {
        name: view.i18n!.t('live.end_stream'),
      }),
    ).toBeInTheDocument();
  });
  return view;
}

/** Presses the end button and confirms in the dialog that opens. */
async function endStream(i18n: I18n) {
  fireEvent.click(
    screen.getByRole('button', { name: i18n.t('live.end_stream') }),
  );
  const dialog = await screen.findByRole('dialog');
  // The answer of the server is awaited with the press.
  await act(async () => {
    fireEvent.click(
      within(dialog).getByRole('button', { name: i18n.t('live.end_stream') }),
    );
  });
}

describe('LiveBroadcaster', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(liveApi.getCapacity).mockResolvedValue({
      livesFull: false,
      recording: 'AVAILABLE',
    });
  });

  // The live server takes so many lives, and the recorder so many
  // recordings, at once.
  describe('when the live server is full', () => {
    it('says lives are full and does not offer to go live', async () => {
      vi.mocked(liveApi.getCapacity).mockResolvedValue({
        livesFull: true,
        recording: 'AVAILABLE',
      });
      const { i18n } = renderWithProviders(<LiveBroadcaster />);

      expect(await screen.findByRole('status')).toHaveTextContent(
        'Lives are full right now. Try again in a few minutes.',
      );
      expect(
        screen.getByRole('button', { name: i18n!.t('live.start_button') }),
      ).toBeDisabled();
    });

    it('says before going live that this live will not be recorded, and still lets it start', async () => {
      vi.mocked(liveApi.getCapacity).mockResolvedValue({
        livesFull: false,
        recording: 'FULL',
      });
      const { i18n } = renderWithProviders(<LiveBroadcaster />);

      expect(await screen.findByRole('status')).toHaveTextContent(
        'This live won’t be recorded this time: too many lives are being recorded right now.',
      );
      expect(
        screen.getByRole('button', { name: i18n!.t('live.start_button') }),
      ).toBeEnabled();

      // A practice is never recorded: nothing is said of it.
      fireEvent.click(
        screen.getByRole('button', { name: i18n!.t('live.audience.PRACTICE') }),
      );
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('does not keep an older "full" once asking again fails: the start decides', async () => {
      // An answer from a moment ago said lives were full; asking again fails.
      const queryClient = createTestQueryClient();
      queryClient.setQueryData(['live', 'capacity'], {
        livesFull: true,
        recording: 'FULL',
      });
      vi.mocked(liveApi.getCapacity).mockRejectedValue(new Error('offline'));
      const { i18n } = renderWithProviders(<LiveBroadcaster />, {
        queryClient,
      });

      await waitFor(() => expect(liveApi.getCapacity).toHaveBeenCalled());
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: i18n!.t('live.start_button') }),
        ).toBeEnabled(),
      );
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('says nothing when there is room and the live will be recorded', async () => {
      renderWithProviders(<LiveBroadcaster />);
      await waitFor(() => expect(liveApi.getCapacity).toHaveBeenCalled());
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('tells the host on air when the recorder filled up meanwhile', async () => {
      vi.mocked(apiClient.post).mockResolvedValue({
        data: {
          token: 'lk-token',
          stream: { id: 'stream-1' },
          recording: 'SKIPPED_LIMIT',
        },
      });
      const { i18n } = renderWithProviders(<LiveBroadcaster />);
      fireEvent.click(
        screen.getByRole('button', { name: i18n!.t('live.start_button') }),
      );

      await waitFor(() =>
        expect(toast).toHaveBeenCalledWith(
          'This live isn’t being recorded this time: too many lives are being recorded right now.',
        ),
      );
    });

    it('says lives are full when they filled up meanwhile, and asks again', async () => {
      vi.mocked(apiClient.post).mockRejectedValue({
        status: 409,
        data: { errorCode: 'LIVES_FULL' },
      });
      const { i18n } = renderWithProviders(<LiveBroadcaster />);
      await waitFor(() => expect(liveApi.getCapacity).toHaveBeenCalledTimes(1));
      fireEvent.click(
        screen.getByRole('button', { name: i18n!.t('live.start_button') }),
      );

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          'Lives are full right now. Try again in a few minutes.',
        ),
      );
      await waitFor(() => expect(liveApi.getCapacity).toHaveBeenCalledTimes(2));
    });
  });

  it('uses catalog copy on the setup screen', () => {
    const { i18n } = renderWithProviders(<LiveBroadcaster />);

    expect(i18n!.t('live.setup_title')).toBe('Before going live');
    expect(
      screen.getByRole('heading', { name: i18n!.t('live.setup_title') }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('textbox', { name: i18n!.t('live.title_label') }),
    ).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText(i18n!.t('live.title_placeholder')),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: i18n!.t('live.start_button') }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: i18n!.t('common.close') }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Empezar directo' }),
    ).not.toBeInTheDocument();
  });

  it('uses Spanish setup copy', () => {
    const { i18n } = renderWithProviders(<LiveBroadcaster />, { lng: 'es' });

    expect(i18n!.t('live.setup_title')).toBe('Antes de emitir en directo');
    expect(
      screen.getByRole('heading', { name: i18n!.t('live.setup_title') }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: i18n!.t('live.start_button') }),
    ).toBeInTheDocument();
  });

  it('labels end stream from the catalog after start', async () => {
    const { i18n } = await startStream();

    expect(i18n!.t('live.end_stream')).toBe('End livestream');
    expect(
      screen.getByRole('button', { name: i18n!.t('live.end_stream') }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Terminar transmisión' }),
    ).not.toBeInTheDocument();
  });

  it('shows the ended summary from the catalog', async () => {
    const { i18n } = await startStream();

    await endStream(i18n!);

    expect(
      await screen.findByRole('heading', { name: i18n!.t('live.ended_title') }),
    ).toBeInTheDocument();
    expect(screen.getByText(i18n!.t('live.ended_summary'))).toBeInTheDocument();
    expect(screen.getByText(i18n!.t('live.viewers_peak'))).toBeInTheDocument();
    expect(screen.getByText(i18n!.t('live.likes'))).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: i18n!.t('live.close_summary') }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Live Finalizado')).not.toBeInTheDocument();
  });

  describe('ending the live', () => {
    it('asks before ending, and keeps broadcasting when the answer is no', async () => {
      const { i18n } = await startStream();

      fireEvent.click(
        screen.getByRole('button', { name: i18n!.t('live.end_stream') }),
      );
      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog).getByText(i18n!.t('live.end_confirm_title')),
      ).toBeInTheDocument();
      const ended = () =>
        vi
          .mocked(apiClient.post)
          .mock.calls.filter(([url]) => url === '/live/end');
      expect(ended()).toEqual([]);

      fireEvent.click(
        within(dialog).getByRole('button', {
          name: i18n!.t('live.end_confirm_keep'),
        }),
      );

      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
      expect(ended()).toEqual([]);
      expect(screen.getByTestId('livekit-room')).toBeInTheDocument();
    });

    it('stays on air and says so when the server could not end the live', async () => {
      const { i18n } = await startStream();
      vi.mocked(apiClient.post).mockImplementation((url: string) =>
        url === '/live/end'
          ? Promise.reject(new Error('down'))
          : Promise.resolve({ data: {} }),
      );

      await endStream(i18n!);

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(i18n!.t('live.end_failed')),
      );
      expect(screen.getByTestId('livekit-room')).toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: i18n!.t('live.ended_title') }),
      ).not.toBeInTheDocument();
    });
  });

  it('says so when the live could not start, and lets the person try again', async () => {
    vi.mocked(apiClient.post).mockRejectedValue(new Error('down'));
    const { i18n } = renderWithProviders(<LiveBroadcaster />);
    const start = screen.getByRole('button', {
      name: i18n!.t('live.start_button'),
    });

    fireEvent.click(start);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(i18n!.t('live.start_failed')),
    );
    expect(
      screen.getByRole('button', { name: i18n!.t('live.start_button') }),
    ).toBeEnabled();
  });

  describe('inviting guests', () => {
    async function invite(
      view: ReturnType<typeof renderWithProviders>,
      username: string,
    ) {
      fireEvent.click(
        screen.getByRole('button', {
          name: view.i18n!.t('live.guests.invite'),
        }),
      );
      fireEvent.change(
        screen.getByRole('textbox', {
          name: view.i18n!.t('live.cohost_input_label'),
        }),
        { target: { value: username } },
      );
      // The answer of the server is awaited with the press.
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', {
            name: view.i18n!.t('live.cohost_invite_send'),
          }),
        );
      });
    }

    const found = (username: string) =>
      vi
        .mocked(profileApi.getProfile)
        .mockImplementation(
          async (name: string) =>
            ({ data: { id: `profile-${name}`, username: name } }) as never,
        ) && username;

    it('invites the account on air and shows it as invited, with a named way to take it off', async () => {
      found('ana');
      vi.mocked(liveApi.inviteGuest).mockResolvedValue({} as never);
      const view = await startStream();

      await invite(view, '@ana');

      await waitFor(() =>
        expect(liveApi.inviteGuest).toHaveBeenCalledWith(
          'stream-1',
          'profile-ana',
        ),
      );
      expect(profileApi.getProfile).toHaveBeenCalledWith('ana');
      expect(await screen.findByText('@ana')).toBeInTheDocument();
      expect(
        screen.getByText(view.i18n!.t('live.guests.status.INVITED')),
      ).toBeInTheDocument();

      vi.mocked(liveApi.removeGuest).mockResolvedValue({} as never);
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', {
            name: view.i18n!.t('live.guests.remove', { username: 'ana' }),
          }),
        );
      });
      expect(liveApi.removeGuest).toHaveBeenCalledWith(
        'stream-1',
        'profile-ana',
      );
      expect(screen.queryByText('@ana')).not.toBeInTheDocument();
    });

    it('chooses guests before going live and invites them when it starts', async () => {
      found('ana');
      vi.mocked(liveApi.inviteGuest).mockResolvedValue({} as never);
      serverStarts();
      const view = renderWithProviders(<LiveBroadcaster />);

      await invite(view, 'ana');

      expect(await screen.findByText('@ana')).toBeInTheDocument();
      expect(
        screen.getByText(view.i18n!.t('live.guests.status.QUEUED')),
      ).toBeInTheDocument();
      expect(liveApi.inviteGuest).not.toHaveBeenCalled();

      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', {
            name: view.i18n!.t('live.start_button'),
          }),
        );
      });
      await waitFor(() =>
        expect(liveApi.inviteGuest).toHaveBeenCalledWith(
          'stream-1',
          'profile-ana',
        ),
      );
    });

    it('stops offering to invite once the live has all its guests', async () => {
      found('x');
      const view = renderWithProviders(<LiveBroadcaster />);
      for (const name of ['ana', 'luis', 'eva']) {
        await invite(view, name);
      }

      expect(
        screen.queryByRole('button', {
          name: view.i18n!.t('live.guests.invite'),
        }),
      ).not.toBeInTheDocument();
    });

    it('says the account was not found, and invites nobody', async () => {
      vi.mocked(profileApi.getProfile).mockRejectedValue(new Error('404'));
      const view = await startStream();

      await invite(view, 'nadie');

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          view.i18n!.t('live.guests.error.not_found', { username: 'nadie' }),
        ),
      );
      expect(liveApi.inviteGuest).not.toHaveBeenCalled();
    });

    it('says the invitation failed', async () => {
      found('ana');
      vi.mocked(liveApi.inviteGuest).mockRejectedValue(new Error('down'));
      const view = await startStream();

      await invite(view, 'ana');

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          view.i18n!.t('live.guests.error.failed', { username: 'ana' }),
        ),
      );
    });

    it('says when a guest could not be taken off', async () => {
      found('ana');
      vi.mocked(liveApi.inviteGuest).mockResolvedValue({} as never);
      vi.mocked(liveApi.removeGuest).mockRejectedValue(new Error('down'));
      const view = await startStream();
      await invite(view, 'ana');

      await act(async () => {
        fireEvent.click(
          await screen.findByRole('button', {
            name: view.i18n!.t('live.guests.remove', { username: 'ana' }),
          }),
        );
      });

      expect(toast.error).toHaveBeenCalledWith(
        view.i18n!.t('live.guests.remove_failed'),
      );
    });
  });

  it('lays the bands on the shared margins of Live, never on a distance of their own', async () => {
    await startStream();

    const top = screen.getByTestId('live-top-band').className;
    expect(top).toContain('top-(--live-top)');
    expect(top).toContain('inset-x-(--live-side)');
    const bottom = screen.getByTestId('live-bottom-band').className;
    expect(bottom).toContain('pb-(--live-bottom)');
    expect(bottom).toContain('px-(--live-side)');
  });

  it('names every control of the live screen', async () => {
    const { i18n } = await startStream();

    for (const name of [
      i18n!.t('live.end_stream'),
      i18n!.t('live.camera_off'),
      i18n!.t('live.mic_off'),
      i18n!.t('live.qna.title'),
      i18n!.t('live.guests.invite'),
      i18n!.t('live.turn_camera'),
    ]) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    const field = screen.getByRole('textbox', {
      name: i18n!.t('live.chat_placeholder'),
    });
    // While something is being written, the actions give way to sending it.
    fireEvent.change(field, { target: { value: 'hello' } });
    expect(
      screen.getByRole('button', { name: i18n!.t('live.send_comment') }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: i18n!.t('live.guests.invite') }),
    ).not.toBeInTheDocument();
    // Turning the camera stays at hand, in the column on the right.
    expect(
      screen.getByRole('button', { name: i18n!.t('live.turn_camera') }),
    ).toBeInTheDocument();
  });
});
