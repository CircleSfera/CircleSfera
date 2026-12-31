import { useEffect } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { webrtcService } from '../services/webrtc.service';
import { useSocketStore } from '../stores/socketStore';
import type { CallPass, CallType, CallUser } from '../stores/useCallStore';
import { useCallStore } from '../stores/useCallStore';
import { logger } from '../utils/logger';

// How long a call rings. The server forgets one that is not answered in a
// minute, so the caller gives up before that, while hanging up still reaches
// the other phone; the other phone gives up alone if it never does.
const RINGING_MS = 45_000;
const INCOMING_MS = 60_000;

export const useCallListeners = () => {
  const { t } = useTranslation();
  const socket = useSocketStore((state) => state.socket);
  const { status, setIncomingCall, resetCall } = useCallStore();

  useEffect(() => {
    if (!socket) {
      // Signed out, perhaps while there was no connection to be told by.
      webrtcService.serverLost('io client disconnect');
      return;
    }

    const handleIncoming = ({
      caller,
      type,
    }: {
      caller: CallUser;
      type: CallType;
    }) => {
      const currentStatus = useCallStore.getState().status;
      if (currentStatus !== 'idle') return;
      logger.log('Incoming call from:', caller.profile.username);
      setIncomingCall(caller, type);
    };

    // The call is already over; without this it would just vanish.
    const sayNoDevice = () => {
      toast.error(t('chat.call_no_device'));
    };

    const handleAccepted = async ({
      receiverId,
      pass,
    }: {
      receiverId: string;
      pass?: CallPass;
    }) => {
      logger.log('Call accepted by:', receiverId);
      const { status, remoteUser, callType } = useCallStore.getState();
      // Told again after a loss of connection.
      if (status === 'active' && remoteUser?.id === receiverId) return;
      if (status !== 'ringing' || remoteUser?.id !== receiverId || !callType) {
        // They answered just as this side gave up: they are told, or they
        // would stay in a call with no one.
        socket.emit('call:hangup', { targetId: receiverId, ...pass });
        return;
      }
      useCallStore.setState({ status: 'active', pass: pass ?? null });
      await webrtcService.startCall(receiverId, callType).catch(sayNoDevice);
    };

    const handleSignal = async (relayed: {
      signal: unknown;
      fromId: string;
    }) => {
      const { fromId } = relayed;
      // What the other device sent, which the server passes on unread.
      const signal = relayed.signal as {
        type: string;
        sdp?: string;
        candidate?: RTCIceCandidateInit;
        restart?: number;
        on?: boolean;
      };
      // An offer opens the microphone and the camera: only in a call this
      // person has taken, and from whoever is in it.
      const { status, remoteUser } = useCallStore.getState();
      if (status !== 'active' || remoteUser?.id !== fromId) return;

      if (signal.type === 'offer' && signal.sdp) {
        await webrtcService
          .handleOffer(
            { type: 'offer', sdp: signal.sdp, restart: signal.restart },
            fromId,
          )
          .catch(sayNoDevice);
      } else if (signal.type === 'answer' && signal.sdp) {
        await webrtcService.handleAnswer({
          type: 'answer',
          sdp: signal.sdp,
          restart: signal.restart,
        });
      } else if (signal.type === 'candidate' && signal.candidate) {
        await webrtcService.addIceCandidate(signal.candidate);
      } else if (signal.type === 'screen') {
        useCallStore.setState({ isRemoteScreen: signal.on === true });
      }
    };

    const handleEnded = () => {
      logger.log('Call ended by peer');
      webrtcService.cleanup();
      resetCall();
    };

    // Also what the server answers when the call cannot be made; the caller is
    // told the same in every case.
    const handleDeclined = () => {
      logger.log('Call declined by peer');
      const wasRinging = useCallStore.getState().status === 'ringing';
      webrtcService.cleanup();
      resetCall();
      if (wasRinging) toast(t('chat.call_unavailable'));
    };

    const handlePeerResumed = () => webrtcService.peerResumed();
    const handleConnect = () =>
      webrtcService.serverBack(() => toast(t('chat.call_unavailable')));
    const handleDisconnect = (reason: string) =>
      webrtcService.serverLost(reason);

    // The page is closed or left: the other person is told now, and does not
    // wait for this one to come back.
    const handlePageHide = () => {
      const { status, endCall } = useCallStore.getState();
      if (status !== 'active' && status !== 'ringing') return;
      webrtcService.cleanup();
      endCall();
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('call:peer_resumed', handlePeerResumed);
    window.addEventListener('pagehide', handlePageHide);
    socket.on('call:incoming', handleIncoming);
    socket.on('call:accepted', handleAccepted);
    socket.on('call:signal', handleSignal);
    socket.on('call:ended', handleEnded);
    socket.on('call:declined', handleDeclined);

    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('call:peer_resumed', handlePeerResumed);
      window.removeEventListener('pagehide', handlePageHide);
      socket.off('call:incoming', handleIncoming);
      socket.off('call:accepted', handleAccepted);
      socket.off('call:signal', handleSignal);
      socket.off('call:ended', handleEnded);
      socket.off('call:declined', handleDeclined);
    };
  }, [socket, setIncomingCall, resetCall, t]);

  // A call no one answers stops ringing by itself, on both phones.
  useEffect(() => {
    if (status === 'ringing') {
      const timer = setTimeout(() => {
        webrtcService.cleanup();
        useCallStore.getState().endCall();
        toast(t('chat.call_unavailable'));
      }, RINGING_MS);
      return () => clearTimeout(timer);
    }
    if (status === 'incoming') {
      const timer = setTimeout(resetCall, INCOMING_MS);
      return () => clearTimeout(timer);
    }
  }, [status, resetCall, t]);
};
