import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../services';
import { useSocketStore } from '../stores/socketStore';
import { useCallStore } from '../stores/useCallStore';
import { webrtcService } from './webrtc.service';

vi.mock('../services', () => ({ api: { get: vi.fn() } }));
vi.mock('../utils/logger', () => ({
  logger: { log: vi.fn(), error: vi.fn() },
}));

type Track = {
  kind: string;
  enabled: boolean;
  stop: ReturnType<typeof vi.fn>;
  onended?: () => void;
};
const track = (kind: string): Track => ({
  kind,
  enabled: true,
  stop: vi.fn(),
});

// A set of tracks, as the browser hands the camera, the microphone or a screen.
class FakeStream {
  tracks: Track[];
  constructor(tracks: Track[] = []) {
    this.tracks = [...tracks];
  }
  getTracks = () => this.tracks;
  getAudioTracks = () => this.tracks.filter((t) => t.kind === 'audio');
  getVideoTracks = () => this.tracks.filter((t) => t.kind === 'video');
  addTrack = (added: Track) => {
    this.tracks.push(added);
  };
}

// The connection between the two people, reduced to what the service drives.
class FakeConnection {
  static last: FakeConnection;
  config: RTCConfiguration;
  connectionState = 'new';
  remoteDescription: { type?: string } | null = null;
  localDescription: { type?: string } | null = null;
  senders: { track: Track; replaceTrack: ReturnType<typeof vi.fn> }[] = [];
  addIceCandidate = vi.fn().mockResolvedValue(undefined);
  close = vi.fn();
  setConfiguration = vi.fn();
  onicecandidate: ((e: { candidate: unknown }) => void) | null = null;
  ontrack: ((e: { streams?: FakeStream[]; track: Track }) => void) | null =
    null;
  onconnectionstatechange: (() => void) | null = null;
  constructor(config: RTCConfiguration) {
    this.config = config;
    FakeConnection.last = this;
  }
  addTrack = (added: Track) => {
    this.senders.push({ track: added, replaceTrack: vi.fn() });
  };
  getSenders = () => this.senders;
  createOffer = vi.fn(async (_options?: RTCOfferOptions) => ({
    type: 'offer',
    sdp: 'offer-sdp',
  }));
  createAnswer = async () => ({ type: 'answer', sdp: 'answer-sdp' });
  setLocalDescription = vi.fn(async (description: { type: string }) => {
    this.localDescription = description;
  });
  setRemoteDescription = vi.fn(async (description: { type: string }) => {
    this.remoteDescription = description;
  });
}

const emit = vi.fn();
const engineClose = vi.fn();
// What is asked of the server waits here for the test to answer it.
let asked: [name: string, data: unknown, done: Answered][] = [];
type Answered = (silence: Error | null, answer?: { ok: boolean }) => void;
const line = {
  emit,
  connected: true,
  id: 'line-1',
  io: { engine: { close: engineClose } },
  timeout: () => ({
    emit: (...ask: (typeof asked)[number]) => {
      asked.push(ask);
    },
  }),
};
const getUserMedia = vi.fn();
const getDisplayMedia = vi.fn();
const call = () => useCallStore.getState();

describe('webrtcService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('RTCPeerConnection', FakeConnection);
    vi.stubGlobal('MediaStream', FakeStream);
    vi.stubGlobal(
      'RTCSessionDescription',
      class {
        constructor(init: object) {
          Object.assign(this, init);
        }
      },
    );
    vi.stubGlobal(
      'RTCIceCandidate',
      class {
        constructor(init: object) {
          Object.assign(this, init);
        }
      },
    );
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia, getDisplayMedia },
    });
    getUserMedia.mockImplementation(
      async ({ video }: { video: boolean }) =>
        new FakeStream([track('audio'), ...(video ? [track('video')] : [])]),
    );
    vi.mocked(api.get).mockResolvedValue({ data: [] } as never);
    Object.assign(line, { connected: true, id: 'line-1' });
    useSocketStore.setState({ socket: line as never });
    call().resetCall();
    webrtcService.cleanup();
  });
  afterEach(() => {
    webrtcService.cleanup();
    vi.unstubAllGlobals();
  });

  describe('starting a call', () => {
    it('asks for the microphone and, for a video call, the camera, and sends the offer', async () => {
      await webrtcService.startCall('u-ana', 'video');

      expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: true });
      expect(FakeConnection.last.senders.map((s) => s.track.kind)).toEqual([
        'audio',
        'video',
      ]);
      expect(call().localStream).not.toBeNull();
      expect(emit).toHaveBeenCalledWith('call:signal', {
        targetId: 'u-ana',
        signal: { type: 'offer', sdp: 'offer-sdp' },
      });
    });

    it('asks for no camera on an audio call', async () => {
      await webrtcService.startCall('u-ana', 'audio');
      expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: false });
    });

    it('with no relay servers given, asks no public server of a third party and still places the call', async () => {
      // A service never given servers, as on a page just opened.
      vi.resetModules();
      const { webrtcService: fresh } = await import('./webrtc.service');
      const { api: freshApi } = await import('../services');
      const { useSocketStore: freshSocket } = await import(
        '../stores/socketStore'
      );
      freshSocket.setState({ socket: { emit, connected: true } as never });
      vi.mocked(freshApi.get).mockResolvedValueOnce({ data: [] } as never);
      await fresh.startCall('u-ana', 'audio');
      expect(FakeConnection.last.config.iceServers).toEqual([]);

      fresh.cleanup();
      vi.mocked(freshApi.get).mockRejectedValueOnce(new Error('down'));
      await fresh.startCall('u-ana', 'audio');
      expect(FakeConnection.last.config.iceServers).toEqual([]);
      expect(JSON.stringify(FakeConnection.last.config)).not.toMatch(
        /google|stun:/,
      );
      // The offer still goes: a direct connection is tried.
      expect(emit).toHaveBeenCalledWith('call:signal', {
        targetId: 'u-ana',
        signal: { type: 'offer', sdp: 'offer-sdp' },
      });
      fresh.cleanup();
    });

    it('a call that cannot connect ends and frees the line', async () => {
      useCallStore.setState({
        status: 'active',
        remoteUser: { id: 'u-ana', profile: { username: 'ana' } },
      });
      await webrtcService.startCall('u-ana', 'audio');
      const connection = FakeConnection.last;

      connection.connectionState = 'failed';
      connection.onconnectionstatechange?.();

      expect(connection.close).toHaveBeenCalled();
      expect(call().status).toBe('idle');
      // The server would hold both as busy.
      expect(emit).toHaveBeenCalledWith('call:hangup', { targetId: 'u-ana' });
    });

    it('opens nothing once hung up, however far it had got', async () => {
      // While it waits for the servers.
      let answer!: (value: never) => void;
      vi.mocked(api.get).mockReturnValueOnce(
        new Promise((done) => {
          answer = done;
        }),
      );
      const first = webrtcService.startCall('u-ana', 'video');
      webrtcService.cleanup();
      answer({ data: [] } as never);
      await first;
      expect(getUserMedia).not.toHaveBeenCalled();

      // While the person is asked for the camera.
      const camera = new FakeStream([track('audio'), track('video')]);
      let allow!: (value: FakeStream) => void;
      getUserMedia.mockReturnValueOnce(
        new Promise((done) => {
          allow = done;
        }),
      );
      const second = webrtcService.startCall('u-ana', 'video');
      await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalled());
      webrtcService.cleanup();
      allow(camera);
      await second;

      for (const { stop } of camera.tracks) expect(stop).toHaveBeenCalled();
      expect(call().localStream).toBeNull();
      expect(emit).not.toHaveBeenCalled();
    });

    it('uses the relay servers the product gives, and keeps the last ones when it fails', async () => {
      const servers = [{ urls: 'turn:relay.example', username: 'u' }];
      vi.mocked(api.get).mockResolvedValueOnce({ data: servers } as never);
      await webrtcService.startCall('u-ana', 'audio');
      expect(api.get).toHaveBeenCalledWith('/webrtc/ice-servers');
      expect(FakeConnection.last.config.iceServers).toEqual(servers);

      webrtcService.cleanup();
      vi.mocked(api.get).mockRejectedValueOnce(new Error('down'));
      await webrtcService.startCall('u-ana', 'audio');
      // The last servers that worked are kept.
      expect(FakeConnection.last.config.iceServers).toEqual(servers);
    });

    it('when the microphone is refused: frees the line, tells the other person and reports the failure', async () => {
      getUserMedia.mockRejectedValueOnce(new Error('NotAllowedError'));
      useCallStore.setState({ status: 'ringing' });

      await expect(webrtcService.startCall('u-ana', 'audio')).rejects.toThrow(
        'NotAllowedError',
      );

      expect(FakeConnection.last.close).toHaveBeenCalled();
      expect(call().status).toBe('idle');
      expect(emit).toHaveBeenCalledWith('call:hangup', { targetId: 'u-ana' });
    });
  });

  describe('answering a call', () => {
    it('takes the offer and sends the answer, with the camera only for a video call', async () => {
      useCallStore.setState({ callType: 'video' });

      await webrtcService.handleOffer(
        { type: 'offer', sdp: 'their-offer' },
        'u-ana',
      );

      expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: true });
      expect(FakeConnection.last.setRemoteDescription).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'offer', sdp: 'their-offer' }),
      );
      expect(emit).toHaveBeenCalledWith('call:signal', {
        targetId: 'u-ana',
        signal: { type: 'answer', sdp: 'answer-sdp' },
      });
    });

    it('opens the camera once, however many offers arrive', async () => {
      useCallStore.setState({ callType: 'video' });
      const offer = { type: 'offer', sdp: 'their-offer' } as const;

      await Promise.all([
        webrtcService.handleOffer(offer, 'u-ana'),
        webrtcService.handleOffer(offer, 'u-ana'),
      ]);
      await webrtcService.handleOffer(offer, 'u-ana');

      expect(getUserMedia).toHaveBeenCalledOnce();
    });

    it('keeps the routes that arrive while it is getting ready', async () => {
      const route = { candidate: 'route-0', sdpMid: '0' };
      const answering = webrtcService.handleOffer(
        { type: 'offer', sdp: 'x' },
        'u-ana',
      );
      await webrtcService.addIceCandidate(route);
      await answering;

      expect(FakeConnection.last.addIceCandidate).toHaveBeenCalledWith(
        expect.objectContaining(route),
      );
    });

    it('when the microphone is refused: frees the line, tells the caller and reports the failure', async () => {
      getUserMedia.mockRejectedValueOnce(new Error('NotAllowedError'));
      useCallStore.setState({ status: 'active', callType: 'audio' });

      await expect(
        webrtcService.handleOffer({ type: 'offer', sdp: 'x' }, 'u-ana'),
      ).rejects.toThrow('NotAllowedError');

      expect(call().status).toBe('idle');
      expect(emit).toHaveBeenCalledWith('call:hangup', { targetId: 'u-ana' });
    });
  });

  describe('the route between the two people', () => {
    const candidate = { candidate: 'route-1', sdpMid: '0' };

    it('keeps a route that arrives before the answer and adds it once the answer is in', async () => {
      await webrtcService.startCall('u-ana', 'audio');
      const connection = FakeConnection.last;

      await webrtcService.addIceCandidate(candidate);
      expect(connection.addIceCandidate).not.toHaveBeenCalled();

      await webrtcService.handleAnswer({ type: 'answer', sdp: 'their-answer' });
      await Promise.resolve();
      expect(connection.addIceCandidate).toHaveBeenCalledWith(
        expect.objectContaining(candidate),
      );

      await webrtcService.addIceCandidate({ candidate: 'route-2' });
      expect(connection.addIceCandidate).toHaveBeenCalledTimes(2);
    });

    it('goes on when a route cannot be added', async () => {
      await webrtcService.startCall('u-ana', 'audio');
      await webrtcService.handleAnswer({ type: 'answer', sdp: 'x' });
      FakeConnection.last.addIceCandidate.mockRejectedValueOnce(
        new Error('bad'),
      );

      await expect(
        webrtcService.addIceCandidate(candidate),
      ).resolves.toBeUndefined();
    });

    it('does nothing with an answer or a route when there is no call', async () => {
      await expect(
        webrtcService.handleAnswer({ type: 'answer', sdp: 'x' }),
      ).resolves.toBeUndefined();
      await expect(
        webrtcService.addIceCandidate(candidate),
      ).resolves.toBeUndefined();
    });

    it('sends its own routes to the other person', async () => {
      await webrtcService.startCall('u-ana', 'audio');
      emit.mockClear();

      FakeConnection.last.onicecandidate?.({ candidate });
      FakeConnection.last.onicecandidate?.({ candidate: null });

      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith('call:signal', {
        targetId: 'u-ana',
        signal: { type: 'candidate', candidate },
      });
    });
  });

  describe('what arrives from the other person', () => {
    it('shows their sound and picture, as a new stream each time so the screen updates', async () => {
      await webrtcService.startCall('u-ana', 'video');
      const theirs = new FakeStream([track('audio')]);

      FakeConnection.last.ontrack?.({
        streams: [theirs],
        track: theirs.tracks[0],
      });
      const first = call().remoteStream as unknown as FakeStream;
      expect(first).not.toBe(theirs);
      expect(first.getTracks()).toHaveLength(1);

      // A track that arrives with no stream joins the one already shown.
      FakeConnection.last.ontrack?.({ streams: [], track: track('video') });
      const second = call().remoteStream as unknown as FakeStream;
      expect(second).not.toBe(first);
      expect(second.getTracks().map((t) => t.kind)).toEqual(['audio', 'video']);
    });

    it('frees the line when the connection is closed', async () => {
      await webrtcService.startCall('u-ana', 'audio');
      useCallStore.setState({ status: 'active' });

      FakeConnection.last.connectionState = 'connected';
      FakeConnection.last.onconnectionstatechange?.();
      expect(call()).toMatchObject({
        status: 'active',
        connectionStatus: 'connected',
      });

      FakeConnection.last.connectionState = 'closed';
      FakeConnection.last.onconnectionstatechange?.();
      expect(call().status).toBe('idle');
    });

    it.each(['disconnected', 'failed', 'closed'])(
      'closes the connection and stops the camera, the microphone and a shared screen when it is %s before the two ever connected',
      async (state) => {
        await webrtcService.startCall('u-ana', 'video');
        const connection = FakeConnection.last;
        const mine = connection.senders.map((s) => s.track);
        const shared = track('video');
        getDisplayMedia.mockResolvedValue(new FakeStream([shared]));
        await webrtcService.startScreenShare();

        connection.connectionState = state;
        connection.onconnectionstatechange?.();

        expect(connection.close).toHaveBeenCalled();
        for (const one of [...mine, shared]) {
          expect(one.stop).toHaveBeenCalled();
        }
        expect(call()).toMatchObject({
          status: 'idle',
          isScreenSharing: false,
          localStream: null,
        });
      },
    );
  });

  describe('when the connection is lost', () => {
    const pass = { callId: 'c-1', pass: 'mine' };
    const turn = (state: string) => {
      FakeConnection.last.connectionState = state;
      FakeConnection.last.onconnectionstatechange?.();
    };
    const sent = (type: string) =>
      emit.mock.calls
        .filter(
          ([name, what]) => name === 'call:signal' && what.signal.type === type,
        )
        .map(([, what]) => what.signal);
    const flush = () => vi.advanceTimersByTimeAsync(0);
    /** The server answers everything it was asked. */
    const reply = async (answer: { ok: boolean }) => {
      for (const [, , done] of asked.splice(0)) done(null, answer);
      await flush();
    };
    const talking = async (role: 'caller' | 'called') => {
      useCallStore.setState({
        status: 'active',
        callType: 'video',
        remoteUser: { id: 'u-ana', profile: { username: 'ana' } },
        pass,
      });
      if (role === 'caller') await webrtcService.startCall('u-ana', 'video');
      else {
        await webrtcService.handleOffer({ type: 'offer', sdp: 'x' }, 'u-ana');
      }
      turn('connected');
      // The first offer is well behind.
      vi.advanceTimersByTime(60_000);
      emit.mockClear();
    };

    beforeEach(() => {
      asked = [];
      vi.useFakeTimers();
    });
    afterEach(() => vi.useRealTimers());

    it('says so, looks for it again with a new offer, and goes on when it is back', async () => {
      await talking('caller');
      turn('disconnected');
      expect(call()).toMatchObject({ status: 'active', isReconnecting: true });
      expect(asked.map(([name, data]) => [name, data])).toEqual([
        ['call:resume', pass],
      ]);
      await reply({ ok: true });
      expect(FakeConnection.last.createOffer).toHaveBeenLastCalledWith({
        iceRestart: true,
      });
      expect(sent('offer')).toEqual([
        { type: 'offer', sdp: 'offer-sdp', restart: 1 },
      ]);

      turn('connected');
      expect(call().isReconnecting).toBe(false);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(call().status).toBe('active');
      expect(sent('offer')).toHaveLength(1);
      // The microphone and the camera were opened once.
      expect(getUserMedia).toHaveBeenCalledOnce();
    });

    it('tries again meanwhile, and ends the call and closes everything if it does not come back', async () => {
      await talking('caller');
      const mine = FakeConnection.last.senders.map((s) => s.track);
      turn('failed');
      await reply({ ok: true });
      await vi.advanceTimersByTimeAsync(5_000);
      await reply({ ok: true });
      expect(sent('offer').map(({ restart }) => restart)).toEqual([1, 2]);

      await vi.advanceTimersByTimeAsync(24_999);
      expect(call().status).toBe('active');
      await vi.advanceTimersByTimeAsync(1);

      expect(call()).toMatchObject({ status: 'idle', isReconnecting: false });
      expect(FakeConnection.last.close).toHaveBeenCalled();
      for (const { stop } of mine) expect(stop).toHaveBeenCalled();
      expect(emit).toHaveBeenCalledWith('call:hangup', {
        targetId: 'u-ana',
        ...pass,
      });
      asked = [];
      await vi.advanceTimersByTimeAsync(60_000);
      expect(asked).toEqual([]);
    });

    it('asks for the relay servers again, whose credentials may have run out', async () => {
      await talking('caller');
      const fresh = [{ urls: 'turn:relay.example', username: 'fresh' }];
      vi.mocked(api.get).mockResolvedValueOnce({ data: fresh } as never);
      turn('disconnected');
      await flush();
      expect(FakeConnection.last.setConfiguration).toHaveBeenCalledWith(
        expect.objectContaining({ iceServers: fresh }),
      );
    });

    it('a call that still rings is told of the loss, and stops if it no longer does', async () => {
      const unanswered = vi.fn();
      useCallStore.setState({
        status: 'ringing',
        remoteUser: { id: 'u-ana', profile: { username: 'ana' } },
        pass,
      });
      webrtcService.serverLost('transport close');
      expect(call()).toMatchObject({
        status: 'ringing',
        isReconnecting: false,
      });

      webrtcService.serverBack(unanswered);
      await reply({ ok: true });
      expect([call().status, unanswered.mock.calls]).toEqual(['ringing', []]);

      webrtcService.serverBack(unanswered);
      await reply({ ok: false });
      expect(call().status).toBe('idle');
      expect(unanswered).toHaveBeenCalledOnce();
    });

    it('one answered without a connection waits for the server to take the answer', async () => {
      useCallStore.setState({
        status: 'active',
        callType: 'audio',
        remoteUser: { id: 'u-ana', profile: { username: 'ana' } },
        pass: null,
      });
      const sayAccepted = vi.spyOn(call(), 'sayAccepted');
      webrtcService.serverBack();
      expect(sayAccepted).toHaveBeenCalledOnce();
      expect(call().status).toBe('active');
      useCallStore.setState({ pass });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(call().status).toBe('active');
    });

    it('one with no pass goes on only while the two are connected', async () => {
      await talking('called');
      useCallStore.setState({ pass: null });
      webrtcService.serverBack();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(call().status).toBe('active');
      expect(asked).toEqual([]);
      turn('disconnected');
      expect(call().status).toBe('idle');
    });

    it('takes only the answer to its last offer', async () => {
      await talking('caller');
      turn('disconnected');
      await reply({ ok: true });
      FakeConnection.last.setRemoteDescription.mockClear();

      await webrtcService.handleAnswer({ type: 'answer', sdp: 'old' });
      expect(FakeConnection.last.setRemoteDescription).not.toHaveBeenCalled();
      await webrtcService.handleAnswer({
        type: 'answer',
        sdp: 'new',
        restart: 1,
      });
      expect(FakeConnection.last.setRemoteDescription).toHaveBeenCalledWith(
        expect.objectContaining({ sdp: 'new' }),
      );
    });

    it('the one who was called makes no offer, and answers a new one without opening anything again', async () => {
      await talking('called');
      turn('disconnected');
      await reply({ ok: true });
      expect(sent('offer')).toEqual([]);

      const connection = FakeConnection.last;
      const answering = webrtcService.handleOffer(
        { type: 'offer', sdp: 'again', restart: 3 },
        'u-ana',
      );
      // A way of the new offer, before that offer is taken in.
      const route = { candidate: 'route-3' };
      await webrtcService.addIceCandidate(route);
      expect(connection.addIceCandidate).not.toHaveBeenCalled();
      await answering;

      expect(sent('answer')).toEqual([
        { type: 'answer', sdp: 'answer-sdp', restart: 3 },
      ]);
      expect(connection.addIceCandidate).toHaveBeenCalledWith(
        expect.objectContaining(route),
      );
      expect(FakeConnection.last).toBe(connection);
      expect(getUserMedia).toHaveBeenCalledOnce();
    });

    it('looks for the way again when the other person is back, two offers never close together', async () => {
      await talking('caller');
      webrtcService.peerResumed();
      await flush();
      webrtcService.peerResumed();
      webrtcService.peerResumed();
      await flush();
      expect(sent('offer')).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(2_500);
      expect(sent('offer')).toHaveLength(2);
    });

    it('replaces a connection to the server that does not answer, and only while the call is lost', async () => {
      await talking('caller');
      webrtcService.resume();
      asked.splice(0)[0][2](new Error('timeout'));
      expect(engineClose).not.toHaveBeenCalled();

      turn('disconnected');
      const [[, , done]] = asked.splice(0);
      // It was replaced meanwhile: the new one is left alone.
      line.id = 'line-2';
      done(new Error('timeout'));
      expect(engineClose).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(5_000);
      asked.splice(0)[0][2](new Error('timeout'));
      expect(engineClose).toHaveBeenCalledOnce();
    });

    it('goes on while the two are connected though the server no longer knows the call, and ends once they are not', async () => {
      await talking('caller');
      webrtcService.resume();
      await reply({ ok: false });
      expect(call().status).toBe('active');

      turn('disconnected');
      expect(call().status).toBe('idle');
    });

    it('ends when the call is over by the time it is back', async () => {
      await talking('called');
      turn('disconnected');
      await reply({ ok: false });
      expect(call().status).toBe('idle');
      expect(FakeConnection.last.close).toHaveBeenCalled();
    });

    it('losing only the server keeps the call; signing out ends it', async () => {
      await talking('caller');
      line.connected = false;
      webrtcService.serverLost('transport close');
      // As when the session ran out: it is renewed, and the call goes on.
      webrtcService.serverLost('io server disconnect');
      expect(call()).toMatchObject({ status: 'active', isReconnecting: false });

      // The first contact is not made yet: it is waited for, not for ever.
      FakeConnection.last.connectionState = 'connecting';
      webrtcService.serverLost('ping timeout');
      expect(call()).toMatchObject({ status: 'active', isReconnecting: true });
      FakeConnection.last.onicecandidate?.({ candidate: { candidate: 'r' } });
      expect(sent('candidate')).toEqual([]);

      webrtcService.serverLost('io client disconnect');
      expect(call().status).toBe('idle');
    });

    it('does nothing with an answer of the server that comes once the call is over', async () => {
      await talking('caller');
      turn('disconnected');
      webrtcService.cleanup();
      call().resetCall();
      emit.mockClear();
      await reply({ ok: true });
      expect(emit).not.toHaveBeenCalled();
      expect(call().status).toBe('idle');
    });

    it('tells the other person that it is a screen, when it stops being one, and again after a loss', async () => {
      await talking('caller');
      getDisplayMedia.mockResolvedValue(new FakeStream([track('video')]));
      await webrtcService.startScreenShare();
      webrtcService.peerResumed();
      await webrtcService.stopScreenShare();
      expect(sent('screen').map(({ on }) => on)).toEqual([true, true, false]);
    });
  });

  describe('sharing the screen', () => {
    const screen = () => {
      const shared = track('video');
      getDisplayMedia.mockResolvedValue(new FakeStream([shared]));
      return shared;
    };

    it('sends the screen instead of the camera, keeps the sound, and goes back to the camera', async () => {
      await webrtcService.startCall('u-ana', 'video');
      const camera = FakeConnection.last.senders[1];
      const shared = screen();

      await webrtcService.startScreenShare();
      expect(camera.replaceTrack).toHaveBeenCalledWith(shared);
      expect(call().isScreenSharing).toBe(true);
      expect(
        (call().localStream as unknown as FakeStream)
          .getTracks()
          .map((t) => t.kind),
      ).toEqual(['video', 'audio']);

      await webrtcService.stopScreenShare();
      expect(camera.replaceTrack).toHaveBeenLastCalledWith(camera.track);
      expect(shared.stop).toHaveBeenCalled();
      expect(call().isScreenSharing).toBe(false);
    });

    it('goes back to the camera when sharing is stopped from the browser', async () => {
      await webrtcService.startCall('u-ana', 'video');
      const shared = screen();
      await webrtcService.startScreenShare();

      shared.onended?.();
      await Promise.resolve();
      await Promise.resolve();

      expect(call().isScreenSharing).toBe(false);
    });

    it('does not ask the browser for the screen with no call, nor on an audio call, where there is no camera to replace', async () => {
      await webrtcService.startScreenShare();
      await webrtcService.stopScreenShare();
      expect(getDisplayMedia).not.toHaveBeenCalled();

      await webrtcService.startCall('u-ana', 'audio');
      screen();
      await webrtcService.startScreenShare();

      expect(getDisplayMedia).not.toHaveBeenCalled();
      expect(call().isScreenSharing).toBe(false);
    });

    it('turns the camera off, not the screen, and leaves it off when it returns', async () => {
      await webrtcService.startCall('u-ana', 'video');
      const camera = FakeConnection.last.senders[1].track;
      const shared = screen();
      await webrtcService.startScreenShare();

      webrtcService.setCameraOn(false);
      expect([camera.enabled, shared.enabled]).toEqual([false, true]);
      await webrtcService.stopScreenShare();
      expect(camera.enabled).toBe(false);

      webrtcService.setCameraOn(true);
      expect(camera.enabled).toBe(true);
    });

    it('lets go of a screen chosen once the call is over, and asks for one at a time', async () => {
      await webrtcService.startCall('u-ana', 'video');
      const shared = track('video');
      let choose!: (value: FakeStream) => void;
      getDisplayMedia.mockReturnValueOnce(
        new Promise((done) => {
          choose = done;
        }),
      );
      const sharing = webrtcService.startScreenShare();
      await webrtcService.startScreenShare();
      expect(getDisplayMedia).toHaveBeenCalledOnce();

      webrtcService.cleanup();
      choose(new FakeStream([shared]));
      await sharing;
      expect(shared.stop).toHaveBeenCalled();
      expect(call().isScreenSharing).toBe(false);

      // The next call can share.
      await webrtcService.startCall('u-ana', 'video');
      screen();
      await webrtcService.startScreenShare();
      await webrtcService.startScreenShare();
      expect(getDisplayMedia).toHaveBeenCalledTimes(2);
      expect(call().isScreenSharing).toBe(true);
    });

    it('lets go of a screen that could not be sent, and can share again', async () => {
      await webrtcService.startCall('u-ana', 'video');
      const camera = FakeConnection.last.senders[1];
      camera.replaceTrack.mockRejectedValueOnce(new Error('refused'));
      const shared = screen();

      await webrtcService.startScreenShare();
      expect(shared.stop).toHaveBeenCalled();
      expect(call().isScreenSharing).toBe(false);

      screen();
      await webrtcService.startScreenShare();
      expect(call().isScreenSharing).toBe(true);
    });

    it('changes nothing when the person cancels the choice of screen', async () => {
      await webrtcService.startCall('u-ana', 'video');
      getDisplayMedia.mockRejectedValueOnce(new Error('cancelled'));

      await expect(webrtcService.startScreenShare()).resolves.toBeUndefined();

      expect(call().isScreenSharing).toBe(false);
      expect(
        FakeConnection.last.senders[1].replaceTrack,
      ).not.toHaveBeenCalled();
    });
  });

  it('ending a call closes the connection and stops the camera, the microphone and the shared screen', async () => {
    await webrtcService.startCall('u-ana', 'video');
    const connection = FakeConnection.last;
    const mine = connection.senders.map((s) => s.track);
    const shared = track('video');
    getDisplayMedia.mockResolvedValue(new FakeStream([shared]));
    await webrtcService.startScreenShare();

    webrtcService.cleanup();

    expect(connection.close).toHaveBeenCalled();
    for (const one of [...mine, shared]) expect(one.stop).toHaveBeenCalled();
    // Nothing is left to act on.
    await webrtcService.addIceCandidate({ candidate: 'late' });
    expect(connection.addIceCandidate).not.toHaveBeenCalled();
  });
});
