import {
  Flag,
  Loader2,
  MoreHorizontal,
  Play,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import {
  type LiveRecording,
  recordingLength,
} from '../../services/liveRecordings';
import HlsVideoPlayer from '../common/HlsVideoPlayer';
import ReportModal from '../modals/ReportModal';
import { OptionRow } from '../sheets/OptionsSheet';
import { LiveControl, LiveFrame, LiveHost, LiveSheet } from './LivePieces';

interface LiveReplayPlayerProps {
  recording: LiveRecording | null;
  onClose: () => void;
  // Whose live it was.
  host: { username: string; avatar?: string | null };
  // Whether it is the viewer's own, which they do not report.
  isMine?: boolean;
}

/** The recording of a live, on the same screen the live was watched on. */
export default function LiveReplayPlayer({
  recording,
  ...rest
}: LiveReplayPlayerProps) {
  if (!recording?.replayUrl) return null;
  return (
    <Replay
      key={recording.id}
      recording={recording}
      replayUrl={recording.replayUrl}
      {...rest}
    />
  );
}

function Replay({
  recording,
  replayUrl,
  onClose,
  host,
  isMine = false,
}: LiveReplayPlayerProps & { recording: LiveRecording; replayUrl: string }) {
  const { t } = useTranslation();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isWaiting, setIsWaiting] = useState(true);
  const [isMuted, setIsMuted] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [length, setLength] = useState(
    (recording.recordingDurationMs ?? 0) / 1000,
  );
  const [areOptionsOpen, setAreOptionsOpen] = useState(false);
  const [isReporting, setIsReporting] = useState(false);
  const screenRef = useFocusTrap<HTMLDivElement>(true, undefined, {
    onEscape: onClose,
  });

  // The page under it does not scroll while it plays.
  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.removeProperty('overflow');
    };
  }, []);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => setIsPlaying(false));
    else video.pause();
  };

  const seek = (to: number) => {
    if (videoRef.current) videoRef.current.currentTime = to;
    setSeconds(to);
  };

  return (
    <>
      {createPortal(
        <div
          ref={screenRef}
          role="dialog"
          aria-modal="true"
          aria-label={recording.title || t('live.recording.untitled')}
          tabIndex={-1}
          className="fixed inset-0 z-50 bg-(--surface-base) animate-in fade-in duration-200"
        >
          <LiveFrame
            video={
              <HlsVideoPlayer
                ref={videoRef}
                src={replayUrl}
                hlsUrl={replayUrl}
                poster={recording.thumbnailUrl ?? undefined}
                autoPlay
                playsInline
                muted={isMuted}
                aria-label={t('live.recording.player_label')}
                className="h-full w-full bg-black object-contain"
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
                onWaiting={() => setIsWaiting(true)}
                onPlaying={() => setIsWaiting(false)}
                onCanPlay={() => setIsWaiting(false)}
                onError={() => setIsWaiting(false)}
                onLoadedMetadata={(event) => {
                  setIsWaiting(false);
                  const { duration } = event.currentTarget;
                  if (Number.isFinite(duration)) setLength(duration);
                }}
                onTimeUpdate={(event) =>
                  setSeconds(event.currentTarget.currentTime)
                }
              />
            }
          >
            <button
              type="button"
              aria-label={
                isPlaying
                  ? t('live.recording.pause')
                  : t('live.recording.resume')
              }
              onClick={togglePlay}
              className="pointer-events-auto absolute inset-0 flex items-center justify-center text-white outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/70"
            >
              {isWaiting ? (
                <Loader2 className="h-8 w-8 animate-spin" aria-hidden />
              ) : (
                !isPlaying && (
                  <Play
                    className="live-icon h-14 w-14 fill-current"
                    aria-hidden
                  />
                )
              )}
            </button>

            {/* Whose live it was, and the way out on the right. */}
            <div className="absolute inset-x-(--live-side) top-(--live-top) flex items-start justify-between gap-2">
              <div className="min-w-0 pt-1.5">
                <LiveHost
                  username={host.username}
                  avatar={host.avatar}
                  title={recording.title}
                />
              </div>
              <LiveControl
                label={t('common.close')}
                onClick={onClose}
                className="pointer-events-auto"
              >
                <X className="h-7 w-7" aria-hidden />
              </LiveControl>
            </div>

            <div className="absolute inset-x-(--live-side) bottom-(--live-bottom)">
              <div className="relative z-20 flex items-center justify-between gap-2">
                <p className="live-text text-sm font-semibold tabular-nums text-white">
                  {recordingLength(seconds * 1000)}
                  <span className="font-normal text-white/80">
                    {' / '}
                    {recordingLength(length * 1000)}
                  </span>
                </p>
                <div className="pointer-events-auto flex items-center">
                  <LiveControl
                    label={isMuted ? t('frames.unmute') : t('frames.mute')}
                    onClick={() => setIsMuted((muted) => !muted)}
                  >
                    {isMuted ? (
                      <VolumeX className="h-6 w-6" aria-hidden />
                    ) : (
                      <Volume2 className="h-6 w-6" aria-hidden />
                    )}
                  </LiveControl>
                  {!isMine && (
                    <LiveControl
                      label={t('live.more_options')}
                      onClick={() => setAreOptionsOpen(true)}
                    >
                      <MoreHorizontal className="h-6 w-6" aria-hidden />
                    </LiveControl>
                  )}
                </div>
              </div>
              {/* As tall as a finger needs, without taking that room. */}
              <div className="pointer-events-auto relative -my-2.5 flex h-11 items-center">
                <input
                  type="range"
                  min={0}
                  max={Math.max(length, 1)}
                  step="any"
                  value={Math.min(seconds, Math.max(length, 1))}
                  onChange={(event) => seek(Number(event.target.value))}
                  aria-label={t('frames.progress')}
                  aria-valuetext={recordingLength(seconds * 1000)}
                  className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
                />
                <div className="h-1 w-full overflow-hidden rounded-full bg-white/30 peer-focus-visible:ring-2 peer-focus-visible:ring-white/70">
                  <div
                    className="h-full rounded-full bg-white"
                    style={{
                      width: `${length > 0 ? Math.min(100, (seconds / length) * 100) : 0}%`,
                    }}
                  />
                </div>
              </div>
            </div>

            <LiveSheet
              isOpen={areOptionsOpen}
              onClose={() => setAreOptionsOpen(false)}
              title={t('live.more_options')}
            >
              <OptionRow
                icon={Flag}
                label={t('report.title')}
                onClick={() => {
                  videoRef.current?.pause();
                  setAreOptionsOpen(false);
                  setIsReporting(true);
                }}
                variant="danger"
              />
            </LiveSheet>
          </LiveFrame>
        </div>,
        document.body,
      )}
      <ReportModal
        isOpen={isReporting}
        onClose={() => setIsReporting(false)}
        targetType="LIVE"
        targetId={recording.id}
      />
    </>
  );
}
