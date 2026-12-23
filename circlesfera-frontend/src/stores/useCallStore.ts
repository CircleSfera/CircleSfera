import { create } from 'zustand';
import { useSocketStore } from './socketStore';

export type CallType = 'audio' | 'video';
export type CallStatus =
  'idle' | 'ringing' | 'incoming' | 'active' | 'ended' | 'declined';

export interface CallUser {
  id: string;
  profile: {
    username: string;
    fullName?: string;
    avatar?: string | null;
  };
}

/** What lets this device take an answered call up again after a loss. */
export interface CallPass {
  callId: string;
  pass: string;
}

export interface CallState {
  status: CallStatus;
  remoteUser: CallUser | null;
  callType: CallType | null;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  isScreenSharing: boolean;
  /** What the other person sends is their screen, not their camera. */
  isRemoteScreen: boolean;
  connectionStatus: RTCPeerConnectionState;
  /** The connection was lost and the call waits for it to come back. */
  isReconnecting: boolean;
  pass: CallPass | null;

  setIncomingCall: (user: CallUser, type: CallType) => void;
  acceptCall: () => void;
  // Tells the server that this device answered; harmless if it knows already.
  sayAccepted: () => void;
  declineCall: () => void;
  endCall: () => void;
  initiateCall: (
    targetUserId: string,
    type: CallType,
    remoteUser: CallUser,
  ) => void;
  setLocalStream: (stream: MediaStream | null) => void;
  setRemoteStream: (stream: MediaStream | null) => void;
  setIsScreenSharing: (isScreenSharing: boolean) => void;
  setConnectionStatus: (status: RTCPeerConnectionState) => void;
  resetCall: () => void;
}

const NO_CALL = {
  status: 'idle' as CallStatus,
  callType: null,
  remoteUser: null,
  localStream: null,
  remoteStream: null,
  isScreenSharing: false,
  isRemoteScreen: false,
  connectionStatus: 'new' as RTCPeerConnectionState,
  isReconnecting: false,
  pass: null,
};

// By which the server knows, if this device says again that it answered a
// call, that it is not another one of the same person.
let answerId = '';

export const useCallStore = create<CallState>((set, get) => ({
  ...NO_CALL,

  setConnectionStatus: (status) => set({ connectionStatus: status }),

  initiateCall: (targetUserId, type, remoteUser) => {
    const socket = useSocketStore.getState().socket;
    if (!socket) return;

    set({ status: 'ringing', callType: type, remoteUser });
    socket.emit(
      'call:invite',
      { recipientId: targetUserId, type },
      (answer?: { pass?: CallPass }) => {
        const { status, remoteUser: called, pass } = get();
        if (status === 'ringing' && called === remoteUser && !pass) {
          set({ pass: answer?.pass ?? null });
        }
      },
    );
  },

  setIncomingCall: (caller, type) => {
    // If already in a call, auto-decline or handle busy
    if (get().status !== 'idle') {
      const socket = useSocketStore.getState().socket;
      socket?.emit('call:decline', { callerId: caller.id });
      return;
    }
    set({ status: 'incoming', remoteUser: caller, callType: type });
  },

  acceptCall: () => {
    const socket = useSocketStore.getState().socket;
    const { remoteUser } = get();
    if (socket && remoteUser) {
      answerId = crypto.randomUUID();
      set({ status: 'active' });
      get().sayAccepted();
    }
  },

  sayAccepted: () => {
    const { remoteUser } = get();
    useSocketStore
      .getState()
      .socket?.emit(
        'call:accept',
        { callerId: remoteUser?.id, answerId },
        (answer?: { pass?: CallPass }) => {
          // Unless the call was over by then.
          const { status, remoteUser: other } = get();
          if (answer?.pass && status === 'active' && other === remoteUser) {
            set({ pass: answer.pass });
          }
        },
      );
  },

  declineCall: () => {
    const socket = useSocketStore.getState().socket;
    const { remoteUser } = get();
    if (socket && remoteUser) {
      socket.emit('call:decline', { callerId: remoteUser.id });
    }
    get().resetCall();
  },

  endCall: () => {
    const socket = useSocketStore.getState().socket;
    const { remoteUser, pass } = get();
    if (socket && remoteUser) {
      // With its pass, one hung up without a connection still reaches the
      // server once there is another.
      socket.emit('call:hangup', { targetId: remoteUser.id, ...pass });
    }
    get().resetCall();
  },

  setLocalStream: (stream) => set({ localStream: stream }),
  setRemoteStream: (stream) => set({ remoteStream: stream }),
  setIsScreenSharing: (isScreenSharing) => set({ isScreenSharing }),

  resetCall: () => {
    // Stop all tracks
    const { localStream } = get();
    localStream?.getTracks().forEach((track) => {
      track.stop();
    });

    set(NO_CALL);
  },
}));
