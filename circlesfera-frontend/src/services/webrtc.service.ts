import { api } from '../services';
import { useSocketStore } from '../stores/socketStore';
import { useCallStore } from '../stores/useCallStore';
import { logger } from '../utils/logger';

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
      const pc = await this.open(attempt, userId, type === 'video');
      if (!pc) return;

      // Create offer
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      // Send offer
      useSocketStore.getState().socket?.emit('call:signal', {
        targetId: userId,
        signal: { type: 'offer', sdp: offer.sdp },
      });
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

  async handleOffer(offer: RTCSessionDescriptionInit, fromId: string) {
    // Only the first offer of a call: another would open the microphone and
    // the camera again, out of reach of hanging up.
    const attempt = this.begin();
    if (attempt === null) return;
    try {
      const video = useCallStore.getState().callType === 'video';
      const pc = await this.open(attempt, fromId, video);
      if (!pc) return;

      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      this.processIceCandidateQueue();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      useSocketStore.getState().socket?.emit('call:signal', {
        targetId: fromId,
        signal: { type: 'answer', sdp: answer.sdp },
      });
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

  async handleAnswer(answer: RTCSessionDescriptionInit) {
    if (!this.pc) return;
    await this.pc.setRemoteDescription(new RTCSessionDescription(answer));
    this.processIceCandidateQueue();
  }

  async addIceCandidate(candidate: RTCIceCandidateInit) {
    if (!this.connecting) return;
    // They start to arrive while this side is still getting ready.
    if (!this.pc?.remoteDescription?.type) {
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
        useSocketStore.getState().socket?.emit('call:signal', {
          targetId,
          signal: { type: 'candidate', candidate: event.candidate },
        });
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
      logger.log('WebRTC connection state:', this.pc.connectionState);
      useCallStore.getState().setConnectionStatus(this.pc.connectionState);

      if (
        this.pc.connectionState === 'disconnected' ||
        this.pc.connectionState === 'failed' ||
        this.pc.connectionState === 'closed'
      ) {
        // The call is over, however it ended: close the connection and stop
        // the camera, the microphone and any screen being shared, then free
        // the line.
        this.cleanup();
        // Told to the server too, which would hold both as busy.
        useCallStore.getState().endCall();
      }
    };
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
      // Restore video in local UI
      useCallStore.getState().setLocalStream(this.localStream);
    }
  }

  cleanup() {
    this.attempt += 1;
    this.connecting = false;
    this.askingForScreen = false;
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
