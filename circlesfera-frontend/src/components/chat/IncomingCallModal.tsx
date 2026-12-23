import { Phone, PhoneOff, Video } from 'lucide-react';
import type React from 'react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useCallStore } from '../../stores/useCallStore';
import { logger } from '../../utils/logger';
import UserAvatar from '../UserAvatar';
import { Dialog } from '../ui/Dialog';

export const IncomingCallModal: React.FC = () => {
  const { status, remoteUser, callType, acceptCall, declineCall } =
    useCallStore();
  const { t } = useTranslation();
  const audioRef = useRef<HTMLAudioElement>(null);
  const isIncoming = status === 'incoming' && !!remoteUser;

  useEffect(() => {
    if (isIncoming && audioRef.current) {
      audioRef.current
        .play()
        .catch((e) => logger.error('Audio play blocked:', e));
    } else if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
  }, [isIncoming]);

  return (
    <Dialog
      isOpen={isIncoming}
      onClose={declineCall}
      maxWidth="sm"
      closeOnOverlayClick={false}
      hideCloseButton
      ariaLabel={t(
        callType === 'video'
          ? 'chat.incoming_video_call'
          : 'chat.incoming_audio_call',
      )}
      overlayClassName="z-9999!"
      className="overflow-hidden"
    >
      <div
        data-call-ui
        className="flex flex-col items-center text-center px-4 pt-8 pb-4"
      >
        <audio ref={audioRef} src="/ringtone.mp3" loop preload="auto">
          <track kind="captions" />
        </audio>
        <div className="relative mb-6">
          <div
            aria-hidden
            className="absolute -inset-4 bg-brand-primary/20 rounded-full animate-pulse"
          />
          <div className="relative w-28 h-28">
            <UserAvatar
              size="full"
              src={remoteUser?.profile.avatar}
              alt={remoteUser?.profile.username ?? ''}
            />
          </div>
        </div>

        <h2 className="text-xl font-bold text-white mb-1">
          {remoteUser?.profile.fullName || remoteUser?.profile.username}
        </h2>
        <p className="text-body-sm text-white/70 mb-10">
          {callType === 'video'
            ? t('chat.incoming_video_call')
            : t('chat.incoming_audio_call')}
        </p>

        <div className="flex gap-12 justify-center">
          <button
            type="button"
            onClick={declineCall}
            className="group flex flex-col items-center gap-2 p-2 rounded-xl text-body-sm text-white/80"
          >
            <span className="w-16 h-16 rounded-full bg-red-600 text-white flex items-center justify-center transition-colors group-hover:bg-red-700 group-active:scale-95">
              <PhoneOff size={28} />
            </span>
            {t('chat.decline')}
          </button>

          <button
            type="button"
            onClick={acceptCall}
            className="group flex flex-col items-center gap-2 p-2 rounded-xl text-body-sm text-white/80"
          >
            <span className="w-16 h-16 rounded-full bg-green-600 text-white flex items-center justify-center transition-colors group-hover:bg-green-700 group-active:scale-95">
              {callType === 'video' ? <Video size={28} /> : <Phone size={28} />}
            </span>
            {t('chat.accept')}
          </button>
        </div>
      </div>
    </Dialog>
  );
};
