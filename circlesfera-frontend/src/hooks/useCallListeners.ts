import { useEffect } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { webrtcService } from '../services/webrtc.service';
import { useSocketStore } from '../stores/socketStore';
import type { CallType, CallUser } from '../stores/useCallStore';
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
    if (!socket) return;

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

    const handleAccepted = async ({ receiverId }: { receiverId: string }) => {
      logger.log('Call accepted by:', receiverId);
      const { status, remoteUser, callType } = useCallStore.getState();
      if (status !== 'ringing' || remoteUser?.id !== receiverId || !callType) {
        // They answered just as this side gave up: they are told, or they
        // would stay in a call with no one.
        socket.emit('call:hangup', { targetId: receiverId });
        return;
      }
      useCallStore.setState({ status: 'active' }); // Update caller to active
      await webrtcService.startCall(receiverId, callType).catch(sayNoDevice);
    };

    const handleSignal = async ({
      signal,
      fromId,
    }: {
      signal: { type: string; sdp?: string; candidate?: RTCIceCandidateInit };
      fromId: string;
    }) => {
      // An offer opens the microphone and the camera: only in a call this
      // person has taken, and from whoever is in it.
      const { status, remoteUser } = useCallStore.getState();
      if (status !== 'active' || remoteUser?.id !== fromId) return;

      if (signal.type === 'offer' && signal.sdp) {
        await webrtcService
          .handleOffer({ type: 'offer', sdp: signal.sdp }, fromId)
          .catch(sayNoDevice);
      } else if (signal.type === 'answer' && signal.sdp) {
        await webrtcService.handleAnswer({ type: 'answer', sdp: signal.sdp });
      } else if (signal.type === 'candidate' && signal.candidate) {
        await webrtcService.addIceCandidate(signal.candidate);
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

    socket.on('call:incoming', handleIncoming);
    socket.on('call:accepted', handleAccepted);
    socket.on('call:signal', handleSignal);
    socket.on('call:ended', handleEnded);
    socket.on('call:declined', handleDeclined);

    return () => {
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
