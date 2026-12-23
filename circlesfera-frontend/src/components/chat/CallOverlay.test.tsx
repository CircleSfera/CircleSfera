import { act, fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { webrtcService } from '../../services/webrtc.service';
import { useSocketStore } from '../../stores/socketStore';
import { useCallStore } from '../../stores/useCallStore';
import { renderWithProviders } from '../../test/test-utils';
import { initialsAvatarUrl } from '../../utils/initialsAvatar';
import { CallOverlay } from './CallOverlay';

vi.mock('../../services/webrtc.service', () => ({
  webrtcService: {
    cleanup: vi.fn(),
    startScreenShare: vi.fn(),
    stopScreenShare: vi.fn(),
    setCameraOn: vi.fn(),
  },
}));

const emit = vi.fn();
const ana = { id: 'u-ana', profile: { username: 'ana' } };

describe('CallOverlay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    useSocketStore.setState({ socket: { emit } as never });
    useCallStore.getState().resetCall();
  });

  it('shows nothing when there is no call', () => {
    const { container } = renderWithProviders(<CallOverlay />);
    expect(container).toBeEmptyDOMElement();
  });

  it('says that it is calling until they answer, and shows initials for someone with no photo', () => {
    useCallStore.setState({
      status: 'ringing',
      callType: 'audio',
      remoteUser: ana,
    });
    const { i18n } = renderWithProviders(<CallOverlay />);

    expect(screen.getByText(i18n!.t('chat.calling'))).toBeInTheDocument();
    expect(screen.queryByText(i18n!.t('chat.in_call'))).toBeNull();
    expect(screen.getByAltText('ana')).toHaveAttribute(
      'src',
      initialsAvatarUrl('ana'),
    );

    act(() => useCallStore.setState({ status: 'active' }));
    expect(screen.getByText(i18n!.t('chat.in_call'))).toBeInTheDocument();
  });

  it('offers only to hang up until they answer, and no preview without a camera', () => {
    useCallStore.setState({
      status: 'ringing',
      callType: 'video',
      remoteUser: ana,
    });
    const { container } = renderWithProviders(<CallOverlay />);

    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(container.querySelector('video')).toBeNull();
  });

  it('never says that the microphone is off when a new call starts with it on', () => {
    const track = { enabled: true, stop: vi.fn() };
    const localStream = {
      getAudioTracks: () => [track],
      getTracks: () => [track],
    } as never;
    const talk = () =>
      act(() =>
        useCallStore.setState({
          status: 'active',
          callType: 'audio',
          remoteUser: ana,
          localStream,
        }),
      );
    const { i18n } = renderWithProviders(<CallOverlay />);
    const microphone = () =>
      screen.getByRole('button', { name: i18n!.t('chat.microphone') });

    talk();
    fireEvent.click(microphone());
    expect(track.enabled).toBe(false);
    expect(microphone()).toHaveAttribute('aria-pressed', 'false');

    act(() => useCallStore.getState().resetCall());
    track.enabled = true;
    talk();
    expect(microphone()).toHaveAttribute('aria-pressed', 'true');
  });

  it('turns the camera off and on, and goes on showing a shared screen', () => {
    useCallStore.setState({
      status: 'active',
      callType: 'video',
      remoteUser: ana,
      localStream: { getTracks: () => [] } as never,
      isScreenSharing: true,
    });
    const { i18n, container } = renderWithProviders(<CallOverlay />);
    const camera = screen.getByRole('button', { name: i18n!.t('chat.camera') });

    fireEvent.click(camera);
    expect(webrtcService.setCameraOn).toHaveBeenLastCalledWith(false);
    expect(camera).toHaveAttribute('aria-pressed', 'false');
    expect(container.querySelector('video')).not.toHaveClass('hidden');

    fireEvent.click(camera);
    expect(webrtcService.setCameraOn).toHaveBeenLastCalledWith(true);
  });

  it('says that it is reconnecting while the connection is lost, and the call can still be hung up', () => {
    useCallStore.setState({
      status: 'active',
      callType: 'audio',
      remoteUser: ana,
    });
    const { i18n } = renderWithProviders(<CallOverlay />);
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();

    act(() => useCallStore.setState({ isReconnecting: true }));
    expect(status).toHaveTextContent(i18n!.t('chat.reconnecting'));
    expect(
      screen.getByRole('button', { name: i18n!.t('chat.end_call') }),
    ).toBeEnabled();

    act(() => useCallStore.setState({ isReconnecting: false }));
    expect(status).toBeEmptyDOMElement();
  });

  it('shows the other person filling the phone, and their screen whole', () => {
    useCallStore.setState({
      status: 'active',
      callType: 'video',
      remoteUser: ana,
      remoteStream: { getTracks: () => [] } as never,
    });
    const { container } = renderWithProviders(<CallOverlay />);
    const theirs = container.querySelector('video') as HTMLVideoElement;
    expect(theirs).toHaveClass('object-cover');
    // The player is given the stream once, or it would lose the picture.
    const given = vi.fn();
    const stream = theirs.srcObject;
    Object.defineProperty(theirs, 'srcObject', {
      get: () => stream,
      set: given,
    });

    act(() => useCallStore.setState({ isRemoteScreen: true }));
    expect(theirs).toHaveClass('object-contain');
    expect(theirs).not.toHaveClass('object-cover');
    expect(given).not.toHaveBeenCalled();
  });

  it('hanging up closes the connection and stops capture before freeing the line, and tells the other person', () => {
    useCallStore.setState({
      status: 'active',
      callType: 'video',
      remoteUser: ana,
    });
    const order: string[] = [];
    vi.mocked(webrtcService.cleanup).mockImplementation(() => {
      order.push(`cleanup while ${useCallStore.getState().status}`);
    });
    emit.mockImplementation((name: string) => order.push(name));
    const { i18n } = renderWithProviders(<CallOverlay />);

    fireEvent.click(
      screen.getByRole('button', { name: i18n!.t('chat.end_call') }),
    );

    expect(order).toEqual(['cleanup while active', 'call:hangup']);
    expect(emit).toHaveBeenCalledWith('call:hangup', { targetId: 'u-ana' });
    expect(useCallStore.getState().status).toBe('idle');
  });
});
