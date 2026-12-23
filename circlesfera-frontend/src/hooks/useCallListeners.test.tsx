import { act, renderHook } from '@testing-library/react';
import { toast } from 'react-hot-toast';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { webrtcService } from '../services/webrtc.service';
import { useSocketStore } from '../stores/socketStore';
import { type CallUser, useCallStore } from '../stores/useCallStore';
import { useCallListeners } from './useCallListeners';

vi.mock('../services/webrtc.service', () => ({
  webrtcService: {
    startCall: vi.fn(async () => undefined),
    handleOffer: vi.fn(async () => undefined),
    handleAnswer: vi.fn(),
    addIceCandidate: vi.fn(),
    cleanup: vi.fn(),
    serverBack: vi.fn(),
    peerResumed: vi.fn(),
    serverLost: vi.fn(),
  },
}));
vi.mock('react-hot-toast', () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
}));
vi.mock('../utils/logger', () => ({
  logger: { log: vi.fn(), error: vi.fn() },
}));

const ana: CallUser = { id: 'u-ana', profile: { username: 'ana' } };
const handlers = new Map<string, (payload: never) => unknown>();
const socket = {
  emit: vi.fn(),
  on: vi.fn((name: string, run: (payload: never) => unknown) => {
    handlers.set(name, run);
  }),
  // Removed only when it is the same listener that was added: removing
  // another one would leave the real one in place.
  off: vi.fn((name: string, run: (payload: never) => unknown) => {
    if (handlers.get(name) === run) handlers.delete(name);
  }),
};
const receive = (name: string, payload: unknown = {}) =>
  handlers.get(name)?.(payload as never);

describe('useCallListeners', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    handlers.clear();
    useSocketStore.setState({ socket: socket as never });
    useCallStore.getState().resetCall();
  });

  it('listens for calls while connected, and stops when it is removed', () => {
    const { unmount } = renderHook(() => useCallListeners());
    expect([...handlers.keys()].sort()).toEqual([
      'call:accepted',
      'call:declined',
      'call:ended',
      'call:incoming',
      'call:peer_resumed',
      'call:signal',
      'connect',
      'disconnect',
    ]);

    unmount();
    expect(handlers.size).toBe(0);
  });

  it('takes the call up again when the connection comes back, and knows when it is lost', () => {
    renderHook(() => useCallListeners());
    receive('disconnect', 'transport close');
    expect(webrtcService.serverLost).toHaveBeenCalledWith('transport close');
    receive('connect');
    expect(webrtcService.serverBack).toHaveBeenCalledOnce();
    // One that no longer rings by then is said to be unavailable.
    const [stopped] = vi.mocked(webrtcService.serverBack).mock.calls[0];
    stopped?.();
    expect(toast).toHaveBeenCalledOnce();
    receive('call:peer_resumed');
    expect(webrtcService.peerResumed).toHaveBeenCalledOnce();
  });

  it('shows a screen as a screen, only from whoever is in the call', () => {
    renderHook(() => useCallListeners());
    useCallStore.setState({ status: 'active', remoteUser: ana });
    const signal = { type: 'screen', on: true };
    receive('call:signal', { signal, fromId: 'u-luis' });
    expect(useCallStore.getState().isRemoteScreen).toBe(false);
    receive('call:signal', { signal, fromId: 'u-ana' });
    expect(useCallStore.getState().isRemoteScreen).toBe(true);
    receive('call:signal', { signal: { type: 'screen' }, fromId: 'u-ana' });
    expect(useCallStore.getState().isRemoteScreen).toBe(false);
  });

  it('hangs up when the page is closed, and leaves a call not taken ringing elsewhere', () => {
    renderHook(() => useCallListeners());
    useCallStore.setState({ status: 'incoming', remoteUser: ana });
    act(() => void window.dispatchEvent(new Event('pagehide')));
    expect(socket.emit).not.toHaveBeenCalled();

    act(() => useCallStore.setState({ status: 'active' }));
    act(() => void window.dispatchEvent(new Event('pagehide')));
    expect(webrtcService.cleanup).toHaveBeenCalled();
    expect(socket.emit).toHaveBeenCalledWith('call:hangup', {
      targetId: 'u-ana',
    });
  });

  it('hears once that they answered, though it is told again', async () => {
    renderHook(() => useCallListeners());
    act(() =>
      useCallStore.setState({
        status: 'ringing',
        callType: 'audio',
        remoteUser: ana,
      }),
    );
    await act(async () => {
      await receive('call:accepted', { receiverId: 'u-ana' });
      await receive('call:accepted', { receiverId: 'u-ana' });
    });
    expect(webrtcService.startCall).toHaveBeenCalledOnce();
    expect(socket.emit).not.toHaveBeenCalled();
  });

  it('listens for nothing without a connection, and ends the call of who signed out', () => {
    useSocketStore.setState({ socket: null });
    renderHook(() => useCallListeners());
    expect(socket.on).not.toHaveBeenCalled();
    expect(webrtcService.serverLost).toHaveBeenCalledWith(
      'io client disconnect',
    );
  });

  it('shows an incoming call when the line is free, and ignores it during another call', () => {
    renderHook(() => useCallListeners());

    act(() => {
      receive('call:incoming', { caller: ana, type: 'video' });
    });
    expect(useCallStore.getState()).toMatchObject({
      status: 'incoming',
      remoteUser: ana,
      callType: 'video',
    });

    act(() => {
      receive('call:incoming', {
        caller: { id: 'u-luis', profile: { username: 'luis' } },
        type: 'audio',
      });
    });
    expect(useCallStore.getState().remoteUser).toBe(ana);
  });

  it('opens the connection with the other person once they answer', async () => {
    renderHook(() => useCallListeners());
    act(() =>
      useCallStore.setState({
        status: 'ringing',
        callType: 'audio',
        remoteUser: ana,
      }),
    );

    await act(async () => {
      await receive('call:accepted', { receiverId: 'u-ana' });
    });

    expect(useCallStore.getState().status).toBe('active');
    expect(webrtcService.startCall).toHaveBeenCalledWith('u-ana', 'audio');
  });

  it('hangs up on whoever answers when it is no longer calling them', async () => {
    renderHook(() => useCallListeners());

    for (const state of [
      { status: 'idle', remoteUser: null },
      { status: 'ringing', remoteUser: { ...ana, id: 'u-luis' } },
    ] as const) {
      act(() => useCallStore.setState({ ...state, callType: 'audio' }));
      await act(async () => {
        await receive('call:accepted', { receiverId: 'u-ana' });
      });
      expect(socket.emit).toHaveBeenLastCalledWith('call:hangup', {
        targetId: 'u-ana',
      });
      expect(useCallStore.getState().status).toBe(state.status);
    }
    expect(webrtcService.startCall).not.toHaveBeenCalled();
  });

  it('says why when the microphone or the camera cannot be used, on either side', async () => {
    renderHook(() => useCallListeners());
    const refused = new Error('NotAllowedError');
    vi.mocked(webrtcService.startCall).mockRejectedValueOnce(refused);
    vi.mocked(webrtcService.handleOffer).mockRejectedValueOnce(refused);

    act(() =>
      useCallStore.setState({
        status: 'ringing',
        callType: 'audio',
        remoteUser: ana,
      }),
    );
    await act(async () => {
      await receive('call:accepted', { receiverId: 'u-ana' });
    });
    expect(toast.error).toHaveBeenCalledTimes(1);

    await receive('call:signal', {
      signal: { type: 'offer', sdp: 'x' },
      fromId: 'u-ana',
    });
    expect(toast.error).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['before the call is taken', 'incoming', 'u-ana'],
    ['with no call', 'idle', 'u-ana'],
    ['from someone who is not in the call', 'active', 'u-luis'],
  ] as const)('acts on no signal %s', async (_when, status, fromId) => {
    renderHook(() => useCallListeners());
    act(() => useCallStore.setState({ status, remoteUser: ana }));

    for (const signal of [
      { type: 'offer', sdp: 'x' },
      { type: 'answer', sdp: 'x' },
      { type: 'candidate', candidate: { candidate: 'c' } },
    ]) {
      await receive('call:signal', { signal, fromId });
    }

    expect(webrtcService.handleOffer).not.toHaveBeenCalled();
    expect(webrtcService.handleAnswer).not.toHaveBeenCalled();
    expect(webrtcService.addIceCandidate).not.toHaveBeenCalled();
  });

  it('hands each signal of the connection to the right step', async () => {
    renderHook(() => useCallListeners());
    act(() => useCallStore.setState({ status: 'active', remoteUser: ana }));

    await receive('call:signal', {
      signal: { type: 'offer', sdp: 'offer-sdp' },
      fromId: 'u-ana',
    });
    expect(webrtcService.handleOffer).toHaveBeenCalledWith(
      { type: 'offer', sdp: 'offer-sdp' },
      'u-ana',
    );

    await receive('call:signal', {
      signal: { type: 'answer', sdp: 'answer-sdp' },
      fromId: 'u-ana',
    });
    expect(webrtcService.handleAnswer).toHaveBeenCalledWith({
      type: 'answer',
      sdp: 'answer-sdp',
    });

    const candidate = { candidate: 'c', sdpMid: '0' };
    await receive('call:signal', {
      signal: { type: 'candidate', candidate },
      fromId: 'u-ana',
    });
    expect(webrtcService.addIceCandidate).toHaveBeenCalledWith(candidate);
  });

  it('ignores a signal that carries nothing to act on', async () => {
    renderHook(() => useCallListeners());
    act(() => useCallStore.setState({ status: 'active', remoteUser: ana }));

    await receive('call:signal', {
      signal: { type: 'offer' },
      fromId: 'u-ana',
    });
    await receive('call:signal', {
      signal: { type: 'answer' },
      fromId: 'u-ana',
    });
    await receive('call:signal', {
      signal: { type: 'candidate' },
      fromId: 'u-ana',
    });
    await receive('call:signal', {
      signal: { type: 'other' },
      fromId: 'u-ana',
    });

    expect(webrtcService.handleOffer).not.toHaveBeenCalled();
    expect(webrtcService.handleAnswer).not.toHaveBeenCalled();
    expect(webrtcService.addIceCandidate).not.toHaveBeenCalled();
  });

  it('says so when the call is not taken, and not when one is not placing it', () => {
    renderHook(() => useCallListeners());

    act(() => useCallStore.setState({ status: 'incoming', remoteUser: ana }));
    act(() => {
      receive('call:declined');
    });
    expect(toast).not.toHaveBeenCalled();

    act(() => useCallStore.setState({ status: 'ringing', remoteUser: ana }));
    act(() => {
      receive('call:declined');
    });
    expect(toast).toHaveBeenCalledExactlyOnceWith('Not available right now');
    expect(useCallStore.getState().status).toBe('idle');
  });

  describe('when no one answers', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('hangs up by itself for the one who calls, in time to tell the other phone', () => {
      renderHook(() => useCallListeners());
      act(() => useCallStore.getState().initiateCall('u-ana', 'audio', ana));

      act(() => vi.advanceTimersByTime(44_000));
      expect(useCallStore.getState().status).toBe('ringing');

      // The server forgets the call after a minute.
      act(() => vi.advanceTimersByTime(10_000));
      expect(socket.emit).toHaveBeenCalledWith('call:hangup', {
        targetId: 'u-ana',
      });
      expect(webrtcService.cleanup).toHaveBeenCalled();
      expect(useCallStore.getState().status).toBe('idle');
      expect(toast).toHaveBeenCalledOnce();
    });

    it('stops ringing for the one who is called', () => {
      renderHook(() => useCallListeners());
      act(() => {
        receive('call:incoming', { caller: ana, type: 'audio' });
      });

      act(() => vi.advanceTimersByTime(61_000));
      expect(useCallStore.getState().status).toBe('idle');
      expect(socket.emit).not.toHaveBeenCalled();
      expect(toast).not.toHaveBeenCalled();
    });

    it('leaves a call that was answered alone', () => {
      renderHook(() => useCallListeners());
      act(() => {
        receive('call:incoming', { caller: ana, type: 'audio' });
      });
      act(() => useCallStore.getState().acceptCall());

      act(() => vi.advanceTimersByTime(600_000));
      expect(useCallStore.getState().status).toBe('active');
    });
  });

  it.each(['call:ended', 'call:declined'])(
    'closes the connection and frees the line on %s',
    (name) => {
      renderHook(() => useCallListeners());
      act(() => useCallStore.setState({ status: 'active', remoteUser: ana }));

      act(() => {
        receive(name);
      });

      expect(webrtcService.cleanup).toHaveBeenCalled();
      expect(useCallStore.getState()).toMatchObject({
        status: 'idle',
        remoteUser: null,
      });
    },
  );
});
