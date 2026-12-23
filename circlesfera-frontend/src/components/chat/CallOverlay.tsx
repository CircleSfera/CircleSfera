import { AnimatePresence, motion } from 'framer-motion';
import {
  LoaderCircle,
  Mic,
  MicOff,
  MonitorUp,
  PhoneOff,
  Video,
  VideoOff,
} from 'lucide-react';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { webrtcService } from '../../services/webrtc.service';
import { useCallStore } from '../../stores/useCallStore';
import UserAvatar from '../UserAvatar';

/**
 * Shows a stream in a player, once: given again on every render, the player
 * would start over and lose the picture it holds.
 */
const play = (player: HTMLMediaElement | null, stream: MediaStream | null) => {
  if (player && stream && player.srcObject !== stream) {
    player.srcObject = stream;
  }
};

export const CallOverlay: React.FC = () => {
  const {
    status,
    remoteUser,
    callType,
    localStream,
    remoteStream,
    isScreenSharing,
    isRemoteScreen,
    isReconnecting,
    endCall,
  } = useCallStore();
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const remoteAudioRef = useRef<HTMLAudioElement>(null);
  const ringtoneRef = useRef<HTMLAudioElement>(null);
  const constraintsRef = useRef<HTMLDivElement>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isVideoOff, setIsVideoOff] = useState(false);
  const { t } = useTranslation();

  useEffect(() => {
    if (status === 'ringing' && ringtoneRef.current) {
      ringtoneRef.current
        .play()
        .catch((e) => console.error('Audio play blocked:', e));
    } else if (ringtoneRef.current) {
      ringtoneRef.current.pause();
      ringtoneRef.current.currentTime = 0;
    }
  }, [status]);

  // Each call starts with both on, as the devices do; the screen stays
  // mounted between calls, and would keep what the last one left.
  useEffect(() => {
    if (status !== 'idle') return;
    setIsMuted(false);
    setIsVideoOff(false);
  }, [status]);

  const toggleMute = () => {
    if (localStream) {
      localStream.getAudioTracks().forEach((track) => {
        track.enabled = !track.enabled;
      });
      setIsMuted(!isMuted);
    }
  };

  const toggleVideo = () => {
    if (localStream && callType === 'video') {
      webrtcService.setCameraOn(isVideoOff);
      setIsVideoOff(!isVideoOff);
    }
  };

  // Hanging up ends the call on this side too: the connection is closed and
  // the camera, the microphone and a shared screen are stopped before the
  // line is freed. Freeing the line alone would leave the camera on when the
  // screen was being shared.
  const hangUp = () => {
    webrtcService.cleanup();
    endCall();
  };

  const toggleScreenShare = async () => {
    if (isScreenSharing) {
      await webrtcService.stopScreenShare();
    } else {
      await webrtcService.startScreenShare();
    }
  };

  if (status !== 'active' && status !== 'ringing') return null;

  // Phones have no way to.
  const canShareScreen = !!navigator.mediaDevices?.getDisplayMedia;

  return (
    <AnimatePresence>
      <motion.div
        data-call-ui
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="fixed inset-0 z-9999 bg-black flex flex-col md:flex-row overflow-hidden"
      >
        <audio ref={ringtoneRef} src="/ringtone.mp3" loop preload="auto">
          <track kind="captions" />
        </audio>
        <audio
          ref={(el) => {
            remoteAudioRef.current = el;
            if (callType === 'audio') play(el, remoteStream);
          }}
          autoPlay
          playsInline
        >
          <track kind="captions" />
        </audio>
        {/* Main Background (Remote Video or Avatar) */}
        <div
          ref={constraintsRef}
          className="flex-1 relative bg-surface-elevated flex items-center justify-center overflow-hidden"
        >
          {callType === 'video' && remoteStream ? (
            <video
              ref={(el) => {
                remoteVideoRef.current = el;
                play(el, remoteStream);
              }}
              autoPlay
              playsInline
              // Whole on a wide screen, where a phone's upright picture would
              // lose most of the face; and a screen, whole everywhere.
              className={`absolute inset-0 w-full h-full md:object-contain ${isRemoteScreen ? 'object-contain' : 'object-cover'}`}
            >
              <track kind="captions" />
            </video>
          ) : (
            <div className="flex flex-col items-center gap-4">
              <div className="w-48 h-48 rounded-full overflow-hidden border-4 border-white/10 p-2 shadow-2xl">
                <UserAvatar
                  size="full"
                  src={remoteUser?.profile.avatar}
                  alt={remoteUser?.profile.username || t('chat.remote_user')}
                />
              </div>
              <div className="text-center">
                <h2 className="text-xl font-bold text-white mb-2">
                  {remoteUser?.profile.fullName || remoteUser?.profile.username}
                </h2>
                <p className="text-brand-primary-text font-medium">
                  {status === 'ringing' ? t('chat.calling') : t('chat.in_call')}
                </p>
              </div>
            </div>
          )}

          <div
            role="status"
            className="absolute top-[calc(env(safe-area-inset-top)+16px)] left-4 md:top-8 md:left-8 z-10"
          >
            {isReconnecting && (
              <span className="flex items-center gap-2 px-4 py-2 bg-black/75 rounded-full border border-white/10 text-sm font-medium text-white">
                <LoaderCircle
                  size={16}
                  aria-hidden
                  className="animate-spin motion-reduce:animate-none"
                />
                {t('chat.reconnecting')}
              </span>
            )}
          </div>

          {/* Local Video PIP (For Video Calls) */}
          {callType === 'video' && localStream && (
            <motion.div
              drag
              dragConstraints={constraintsRef}
              dragElastic={0.2}
              whileDrag={{ scale: 1.05, cursor: 'grabbing' }}
              dragMomentum={true}
              className="absolute top-[calc(env(safe-area-inset-top)+16px)] right-4 md:top-8 md:right-8 w-28 md:w-56 aspect-3/4 bg-surface-elevated rounded-lg overflow-hidden border border-white/20 shadow-2xl shadow-black z-10 cursor-grab ring-2 ring-black/50"
            >
              <video
                ref={(el) => {
                  localVideoRef.current = el;
                  play(el, localStream);
                }}
                autoPlay
                playsInline
                muted
                // The camera is shown as a mirror; the screen as it is.
                className={`w-full h-full ${isScreenSharing ? 'object-contain' : `object-cover scale-x-[-1] ${isVideoOff ? 'hidden' : ''}`}`}
              >
                <track kind="captions" />
              </video>
              {isVideoOff && !isScreenSharing && (
                <div className="w-full h-full flex items-center justify-center bg-surface-raised text-white/60">
                  <VideoOff size={32} />
                </div>
              )}
            </motion.div>
          )}

          {/* Bottom Floating Controls */}
          <div className="absolute bottom-[calc(env(safe-area-inset-bottom)+32px)] left-1/2 -translate-x-1/2 flex items-center gap-4 px-6 py-4 bg-black/75 backdrop-blur-md rounded-full border border-white/10 z-20">
            {/* Audio Toggle: there is nothing to silence until they answer */}
            {status === 'active' && (
              <button
                type="button"
                onClick={toggleMute}
                aria-label={t('chat.microphone')}
                aria-pressed={!isMuted}
                className={`p-4 rounded-full transition-all duration-300 shadow-2xl ${isMuted ? 'bg-red-500 text-white shadow-red-500/20' : 'bg-white/10 text-white hover:bg-white/20'}`}
              >
                {isMuted ? <MicOff size={24} /> : <Mic size={24} />}
              </button>
            )}

            {/* Video Toggle (Conditional) */}
            {status === 'active' && callType === 'video' && (
              <>
                <button
                  type="button"
                  onClick={toggleVideo}
                  aria-label={t('chat.camera')}
                  aria-pressed={!isVideoOff}
                  className={`p-4 rounded-full transition-all duration-300 shadow-2xl ${isVideoOff ? 'bg-red-500 text-white shadow-red-500/20' : 'bg-white/10 text-white hover:bg-white/20'}`}
                >
                  {isVideoOff ? <VideoOff size={24} /> : <Video size={24} />}
                </button>

                {canShareScreen && (
                  <button
                    type="button"
                    onClick={toggleScreenShare}
                    aria-label={t('chat.share_screen')}
                    aria-pressed={isScreenSharing}
                    className={`p-4 rounded-full transition-all duration-300 shadow-2xl ${isScreenSharing ? 'bg-brand-primary text-white shadow-brand-primary/20' : 'bg-white/10 text-white hover:bg-white/20'}`}
                  >
                    <MonitorUp size={24} />
                  </button>
                )}
              </>
            )}

            {/* End Call Button */}
            <button
              type="button"
              onClick={hangUp}
              aria-label={t('chat.end_call')}
              className="p-5 rounded-full bg-red-600 text-white hover:bg-red-700 hover:scale-110 active:scale-95 transition-all duration-300 shadow-2xl shadow-red-600/30"
            >
              <PhoneOff size={28} strokeWidth={2.5} />
            </button>
          </div>
        </div>
      </motion.div>
    </AnimatePresence>
  );
};
