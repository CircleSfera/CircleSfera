import { api } from '../services';
import { useSocketStore } from '../stores/socketStore';
import { useCallStore } from '../stores/useCallStore';
import { logger } from '../utils/logger';

// How long a call whose connection was lost waits for it to come back, as when
// a phone goes from wifi to mobile data. The server waits as long.
const GRACE_MS = 30_000;
// How often it is tried again meanwhile.
const RETRY_MS = 5_000;
// How long the server has to say that an answered call is this device's. The
// answer may only be on its way: one given without a connection is sent when
// there is one.
const PASS_MS = 10_000;
// How long the server has to answer before its connection is taken for dead.
const ANSWER_MS = 4_000;
// The least time between two offers: the server drops one made sooner.
const OFFER_EVERY_MS = 2_500;

/** An offer, or the answer to one, with the number of the attempt it is of. */
type Description = RTCSessionDescriptionInit & { restart?: number };

class WebRTCService {
  private pc: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private screenStream: MediaStream | null = null;
  private iceCandidateQueue: RTCIceCandidateInit[] = [];
  // Only the relay servers CircleSfera gives: no public server of a third
  // party is ever asked, so no one else learns who calls. Without them the
  // call tries a direct connection, and one that cannot connect ends as any
  // failed call does (see setupListeners).
  private rtcConfig: RTCConfiguration = { iceServers: [] };

  // Counts the calls, so that one that was over while it waited (for the
  // servers, or for the person to allow the microphone) knows it and stops
  // there: it would otherwise open the camera after hanging up.
  private attempt = 0;
  private connecting = false;
  private askingForScreen = false;

  // Only the one who placed the call makes offers, a new one after each loss;
  // the number tells an answer to the last one from an answer to one before.
  private isCaller = false;
  private restarts = 0;
  private lastOfferAt = 0;
  private restarting: ReturnType<typeof setTimeout> | undefined;
  // The last offer that arrived and is still to be answered.
  private offer: Description | null = null;
  private answering = false;
  private wasConnected = false;
  // While the connection is lost.
  private giveUp: ReturnType<typeof setTimeout> | undefined;
  private retry: ReturnType<typeof setInterval> | undefined;
  private awaitingPass: ReturnType<typeof setTimeout> | undefined;
  // The server no longer knows the call: if it is lost, it is over.
  private forgotten = false;

  /**
   * Sends something to the other person. Without a connection it is dropped,
   * not kept for later: once there is one, a new offer replaces it.
   */
  private send(targetId: string, signal: object) {
    const { socket } = useSocketStore.getState();
    if (socket?.connected) socket.emit('call:signal', { targetId, signal });
  }

  /** Starts a call, or gives nothing when there is one already. */
  private begin(): number | null {
    if (this.connecting) return null;
    this.connecting = true;
    this.attempt += 1;
    return this.attempt;
  }

  /**
   * Opens the connection with the other person and the microphone, and the
   * camera in a video call. Gives nothing when the call ended meanwhile.
   */
  private async open(
    attempt: number,
    userId: string,
    video: boolean,
  ): Promise<RTCPeerConnection | null> {
    await this.fetchIceServers();
    if (attempt !== this.attempt) return null;
    const pc = new RTCPeerConnection(this.rtcConfig);
    this.pc = pc;
    this.setupListeners(userId);

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video,
    });
    if (attempt !== this.attempt) {
      for (const track of stream.getTracks()) track.stop();
      return null;
    }
    this.localStream = stream;
    useCallStore.getState().setLocalStream(stream);
    for (const track of stream.getTracks()) pc.addTrack(track, stream);
    return pc;
  }

  private async fetchIceServers() {
    try {
      const response = await api.get('/webrtc/ice-servers');
      if (Array.isArray(response.data) && response.data.length > 0) {
        this.rtcConfig.iceServers = response.data;
        logger.log('Loaded TURN/STUN servers from backend');
      }
    } catch (error) {
      // The last servers given are kept; with none, a direct connection.
      logger.error('Failed to fetch ICE servers', error);
    }
  }

  async startCall(userId: string, type: 'audio' | 'video') {
    const attempt = this.begin();
    if (attempt === null) return;
    try {
      this.isCaller = true;
      const pc = await this.open(attempt, userId, type === 'video');
      if (!pc) return;

      // Create offer
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      // Send offer
      this.lastOfferAt = Date.now();
      this.send(userId, { type: 'offer', sdp: offer.sdp });
    } catch (error) {
      if (attempt !== this.attempt) return;
      logger.error('Failed to start call (Hardware/Permission issue):', error);

      // Clean up and notify the other party
      this.cleanup();
      useCallStore.getState().resetCall();

      // Notify the backend that the call has been aborted
      useSocketStore.getState().socket?.emit('call:hangup', {
        targetId: userId,
      });

      throw error;
    }
  }

  async handleOffer(offer: Description, fromId: string) {
    if (this.isCaller) return;
    this.offer = offer;
    // Only the first offer of a call opens the microphone and the camera:
    // another would open them again, out of reach of hanging up. One that
    // comes later finds the way to the other person again.
    const attempt = this.begin();
    if (attempt === null) {
      if (!this.localStream) return;
      await this.answer(fromId).catch((error) => {
        logger.error('Failed to answer a new offer in a call', error);
      });
      return;
    }
    try {
      const video = useCallStore.getState().callType === 'video';
      const pc = await this.open(attempt, fromId, video);
      if (!pc) return;
      await this.answer(fromId);
    } catch (error) {
      if (attempt !== this.attempt) return;
      logger.error('Failed to answer call (Hardware/Permission issue):', error);

      this.cleanup();
      useCallStore.getState().resetCall();

      // The call was already taken, so it is ended, not declined: the caller
      // would otherwise stay in it alone.
      useSocketStore.getState().socket?.emit('call:hangup', {
        targetId: fromId,
      });

      throw error;
    }
  }

  /** Answers the last offer, and any that arrives meanwhile. */
  private async answer(userId: string) {
    if (this.answering) return;
    const { attempt, pc } = this;
    if (!pc) return;
    this.answering = true;
    try {
      while (this.offer) {
        const { restart, ...offer } = this.offer;
        this.offer = null;
        await pc.setRemoteDescription(new RTCSessionDescription(offer));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        if (attempt !== this.attempt) return;
        this.send(userId, { type: 'answer', sdp: answer.sdp, restart });
      }
    } finally {
      if (attempt === this.attempt) this.answering = false;
    }
    await this.processIceCandidateQueue();
  }

  async handleAnswer({ restart, ...answer }: Description) {
    // One to an offer that another has replaced is of no use.
    if (!this.pc || (restart ?? 0) !== this.restarts) return;
    await this.pc.setRemoteDescription(new RTCSessionDescription(answer));
    this.processIceCandidateQueue();
  }

  async addIceCandidate(candidate: RTCIceCandidateInit) {
    if (!this.connecting) return;
    // They start to arrive while this side is still getting ready, and those
    // of a new offer before it is taken in.
    if (!this.pc?.remoteDescription?.type || this.offer || this.answering) {
      logger.log('Queuing ICE candidate (waiting for remote description)');
      this.iceCandidateQueue.push(candidate);
      return;
    }
    try {
      await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch (e) {
      logger.error('Error adding ICE candidate', e);
    }
  }

  private async processIceCandidateQueue() {
    if (this.iceCandidateQueue.length > 0) {
      logger.log(
        `Processing ${this.iceCandidateQueue.length} queued ICE candidates`,
      );
      for (const candidate of this.iceCandidateQueue) {
        try {
          await this.pc?.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (e) {
          logger.error('Error adding queued ICE candidate', e);
        }
      }
      this.iceCandidateQueue = [];
    }
  }

  private setupListeners(targetId: string) {
    if (!this.pc) return;

    this.pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.send(targetId, { type: 'candidate', candidate: event.candidate });
      }
    };

    this.pc.ontrack = (event) => {
      const stream = event.streams?.[0];
      if (stream) {
        // Clone the stream to force a new object reference in Zustand/React
        // So that adding a second track (e.g. video) triggers a UI update.
        const updatedStream = new MediaStream(stream.getTracks());
        useCallStore.getState().setRemoteStream(updatedStream);
      } else {
        // Fallback if event.streams is empty
        const currentStream =
          useCallStore.getState().remoteStream || new MediaStream();
        currentStream.addTrack(event.track);
        useCallStore
          .getState()
          .setRemoteStream(new MediaStream(currentStream.getTracks()));
      }
    };

    this.pc.onconnectionstatechange = () => {
      if (!this.pc) return;
      const { connectionState } = this.pc;
      logger.log('WebRTC connection state:', connectionState);
      useCallStore.getState().setConnectionStatus(connectionState);

      if (connectionState === 'connected') {
        this.wasConnected = true;
        this.found();
      } else if (connectionState === 'closed') {
        this.end();
      } else if (
        connectionState === 'disconnected' ||
        connectionState === 'failed'
      ) {
        // A call that never got to connect will not do so now.
        if (this.wasConnected || this.giveUp) this.lose();
        else this.end();
      }
    };
  }

  /**
   * The call is over, however it ended: closes the connection and stops the
   * camera, the microphone and any screen being shared, then frees the line.
   */
  private end() {
    this.cleanup();
    // Told to the server too, which would hold both as busy.
    useCallStore.getState().endCall();
  }

  /** The connection was lost: it is looked for a while before giving up. */
  private lose() {
    if (this.forgotten) {
      this.end();
      return;
    }
    if (this.giveUp) return;
    useCallStore.setState({ isReconnecting: true });
    this.giveUp = setTimeout(() => this.end(), GRACE_MS);
    this.retry = setInterval(() => this.resume(), RETRY_MS);
    // The way through a relay may need new credentials by now.
    const { pc } = this;
    void this.fetchIceServers().then(() => {
      if (pc && this.pc === pc) pc.setConfiguration(this.rtcConfig);
    });
    this.resume();
  }

  /** The two are connected, again or for the first time. */
  private found() {
    clearTimeout(this.giveUp);
    clearInterval(this.retry);
    this.giveUp = undefined;
    this.retry = undefined;
    useCallStore.setState({ isReconnecting: false });
  }

  /**
   * Tells the server that this device is still in the call, from the
   * connection it has now, and looks for the way to the other person again.
   * A phone that changes network may keep a dead connection to the server for
   * most of a minute: one that does not answer is replaced.
   *
   * A call that still rings is told too, as its answer may have gone to a
   * connection that was lost; `onUnanswered` runs if it no longer rings.
   */
  resume(onUnanswered?: () => void) {
    const { socket } = useSocketStore.getState();
    const { status, pass } = useCallStore.getState();
    if (status !== 'active' && status !== 'ringing') return;
    if (!pass || !socket?.connected) return;
    const { id } = socket;
    socket
      .timeout(ANSWER_MS)
      .emit(
        'call:resume',
        pass,
        (silence: Error | null, answer?: { ok?: boolean }) => {
          if (useCallStore.getState().pass !== pass) return;
          if (silence) {
            if (this.giveUp && socket.connected && socket.id === id) {
              socket.io.engine.close();
            }
          } else if (answer?.ok) {
            this.sayWhatIsSeen();
            if (this.pc?.connectionState !== 'connected') this.restart();
          } else {
            const wasRinging = useCallStore.getState().status === 'ringing';
            this.forget();
            if (wasRinging) onUnanswered?.();
          }
        },
      );
  }

  /** There is a connection to the server again, a new one. */
  serverBack(onUnanswered?: () => void) {
    const { status, pass } = useCallStore.getState();
    if (status !== 'active' || pass) {
      this.resume(onUnanswered);
      return;
    }
    // The answer may have gone to a connection the server did not recognise.
    if (!this.pc) useCallStore.getState().sayAccepted();
    // Without a pass there is no way to say which call this device is in.
    clearTimeout(this.awaitingPass);
    this.awaitingPass = setTimeout(() => {
      const { status: now, pass: given } = useCallStore.getState();
      if (now === 'active' && !given) this.forget();
    }, PASS_MS);
  }

  private forget() {
    this.forgotten = true;
    if (this.pc?.connectionState !== 'connected') this.end();
  }

  /** The other person is back, from another connection. */
  peerResumed() {
    this.sayWhatIsSeen();
    this.restart();
  }

  /** The connection to the server was closed; the call may go on without. */
  serverLost(reason: string) {
    const { status } = useCallStore.getState();
    // Signed out. One the server closed may come back, once its session is
    // renewed; if the server ended the call, it says so then.
    if (reason === 'io client disconnect') {
      if (status === 'active' || status === 'ringing') this.end();
    } else if (
      status === 'active' &&
      this.pc?.connectionState !== 'connected'
    ) {
      this.lose();
    }
  }

  /** Looks for a new way to the other person, with a new offer. */
  private async restart() {
    const { attempt, pc } = this;
    const userId = useCallStore.getState().remoteUser?.id;
    // Only in a call whose first offer is made, by the one who made it.
    if (!this.isCaller || !pc?.localDescription || !userId) return;
    const wait = this.lastOfferAt + OFFER_EVERY_MS - Date.now();
    clearTimeout(this.restarting);
    if (wait > 0) {
      this.restarting = setTimeout(() => this.restart(), wait);
      return;
    }
    this.lastOfferAt = Date.now();
    this.restarts += 1;
    const restart = this.restarts;
    try {
      const offer = await pc.createOffer({ iceRestart: true });
      if (attempt !== this.attempt) return;
      await pc.setLocalDescription(offer);
      if (attempt !== this.attempt) return;
      this.send(userId, { type: 'offer', sdp: offer.sdp, restart });
    } catch (error) {
      logger.error('Failed to look for the connection again', error);
    }
  }

  // The other side shows a screen whole and a camera filling the phone.
  private sayWhatIsSeen() {
    const { callType, remoteUser } = useCallStore.getState();
    if (callType !== 'video' || !remoteUser) return;
    this.send(remoteUser.id, { type: 'screen', on: !!this.screenStream });
  }

  /**
   * Turns the camera on or off, not whatever is shown in its place: while the
   * screen is shared, the camera stays as it was left for when it returns.
   */
  setCameraOn(on: boolean) {
    for (const track of this.localStream?.getVideoTracks() ?? []) {
      track.enabled = on;
    }
  }

  async startScreenShare() {
    if (!this.pc || !this.localStream) return;
    // One at a time: a second would leave the first one captured.
    if (this.askingForScreen || this.screenStream) return;

    // The screen takes the place of the camera in the call. Without a camera
    // to replace (an audio call) there is nowhere to send it, so the browser
    // is not asked for the screen at all.
    const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
    if (!sender) return;

    const { attempt } = this;
    this.askingForScreen = true;
    try {
      const screen = await navigator.mediaDevices.getDisplayMedia({
        video: true,
      });
      // The call ended while the person chose what to share.
      if (attempt !== this.attempt) {
        for (const track of screen.getTracks()) track.stop();
        return;
      }
      this.screenStream = screen;

      const screenVideoTrack = screen.getVideoTracks()[0];

      if (screenVideoTrack) {
        await sender.replaceTrack(screenVideoTrack);
        if (attempt !== this.attempt) return;

        // Listen for browser "stop sharing" button
        screenVideoTrack.onended = () => {
          this.stopScreenShare();
        };

        useCallStore.getState().setIsScreenSharing(true);
        this.sayWhatIsSeen();
        // Replace video in local UI
        const newLocalStream = new MediaStream([
          screenVideoTrack,
          ...this.localStream.getAudioTracks(),
        ]);
        useCallStore.getState().setLocalStream(newLocalStream);
      }
    } catch (error) {
      logger.error('Error starting screen share', error);
      // Captured but not sent: it is let go of, and may be asked for again.
      if (attempt === this.attempt) {
        for (const track of this.screenStream?.getTracks() ?? []) track.stop();
        this.screenStream = null;
      }
    } finally {
      if (attempt === this.attempt) this.askingForScreen = false;
    }
  }

  async stopScreenShare() {
    if (!this.pc || !this.localStream || !this.screenStream) return;

    const localVideoTrack = this.localStream.getVideoTracks()[0];
    const sender = this.pc.getSenders().find((s) => s.track?.kind === 'video');

    if (sender && localVideoTrack) {
      const { attempt, screenStream } = this;
      for (const track of screenStream.getTracks()) track.stop();
      this.screenStream = null;
      await sender.replaceTrack(localVideoTrack);
      if (attempt !== this.attempt) return;

      useCallStore.getState().setIsScreenSharing(false);
      this.sayWhatIsSeen();
      // Restore video in local UI
      useCallStore.getState().setLocalStream(this.localStream);
    }
  }

  cleanup() {
    this.attempt += 1;
    this.connecting = false;
    this.askingForScreen = false;
    this.found();
    clearTimeout(this.restarting);
    clearTimeout(this.awaitingPass);
    this.wasConnected = false;
    this.forgotten = false;
    this.isCaller = false;
    this.restarts = 0;
    this.lastOfferAt = 0;
    this.offer = null;
    this.answering = false;
    this.pc?.close();
    this.pc = null;
    this.localStream?.getTracks().forEach((t) => {
      t.stop();
    });
    this.screenStream?.getTracks().forEach((t) => {
      t.stop();
    });
    this.localStream = null;
    this.screenStream = null;
    this.iceCandidateQueue = [];
  }
}

export const webrtcService = new WebRTCService();
