import { act, fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCallStore } from '../../stores/useCallStore';
import { renderWithProviders } from '../../test/test-utils';
import { initialsAvatarUrl } from '../../utils/initialsAvatar';
import { useTabLeftBehind } from '../../utils/sharedSession';
import { IncomingCallModal } from './IncomingCallModal';

vi.mock('../../stores/useCallStore', () => ({
  useCallStore: vi.fn(),
}));

const acceptCall = vi.fn();
const declineCall = vi.fn();

const incomingUser = {
  id: 'user-2',
  profile: {
    username: 'alice',
    fullName: 'Alice A',
    avatar: 'https://cdn.example/alice.jpg',
  },
};

function mockCall(overrides: Record<string, unknown> = {}) {
  vi.mocked(useCallStore).mockReturnValue({
    status: 'incoming',
    remoteUser: incomingUser,
    callType: 'video',
    acceptCall,
    declineCall,
    ...overrides,
  } as never);
}

describe('IncomingCallModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
    HTMLMediaElement.prototype.pause = vi.fn();
  });

  it('renders nothing when there is no incoming call', () => {
    mockCall({ status: 'idle', remoteUser: null, callType: null });

    renderWithProviders(<IncomingCallModal />);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows the caller and a video incoming label', () => {
    mockCall();

    const { i18n } = renderWithProviders(<IncomingCallModal />);

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Alice A')).toBeInTheDocument();
    expect(
      screen.getByText(i18n!.t('chat.incoming_video_call')),
    ).toBeInTheDocument();
    expect(screen.getByText(i18n!.t('chat.decline'))).toBeInTheDocument();
    expect(screen.getByText(i18n!.t('chat.accept'))).toBeInTheDocument();
  });

  it('shows the initials of a caller with no photo', () => {
    mockCall({
      remoteUser: { id: 'user-3', profile: { username: 'bea', avatar: null } },
    });

    renderWithProviders(<IncomingCallModal />);

    expect(screen.getByAltText('bea')).toHaveAttribute(
      'src',
      initialsAvatarUrl('bea'),
    );
  });

  it('shows an audio incoming label', () => {
    mockCall({ callType: 'audio' });

    const { i18n } = renderWithProviders(<IncomingCallModal />);

    expect(
      screen.getByText(i18n!.t('chat.incoming_audio_call')),
    ).toBeInTheDocument();
  });

  it('accepts the call from the accept control', () => {
    mockCall();

    const { i18n } = renderWithProviders(<IncomingCallModal />);
    fireEvent.click(screen.getByText(i18n!.t('chat.accept')));

    expect(acceptCall).toHaveBeenCalledTimes(1);
    expect(declineCall).not.toHaveBeenCalled();
  });

  it('declines from the decline control and Escape, the only two ways', () => {
    mockCall();

    const { i18n } = renderWithProviders(<IncomingCallModal />);
    fireEvent.click(screen.getByText(i18n!.t('chat.decline')));
    expect(screen.getAllByRole('button')).toHaveLength(2);
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(declineCall).toHaveBeenCalledTimes(2);
    expect(acceptCall).not.toHaveBeenCalled();
  });

  it('is over the notice of a tab left behind, and else under the app lock', () => {
    mockCall();
    renderWithProviders(<IncomingCallModal />);
    const overlay = screen.getByRole('dialog').parentElement;
    expect(overlay).toHaveClass('z-[100]');
    expect(overlay).not.toHaveClass('z-9999!');
    act(() =>
      useTabLeftBehind.setState({
        now: { signedIn: true, username: 'dos', before: 'uno' },
      }),
    );
    expect(overlay).toHaveClass('z-9999!');
    act(() => useTabLeftBehind.setState({ now: null }));
  });

  it('does not decline when the overlay is clicked', () => {
    mockCall();

    renderWithProviders(<IncomingCallModal />);
    const overlay = screen.getByRole('dialog').parentElement;
    fireEvent.mouseDown(overlay!);

    expect(declineCall).not.toHaveBeenCalled();
  });
});
