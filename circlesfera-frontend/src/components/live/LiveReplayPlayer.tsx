import { Flag, MoreHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { LiveRecording } from '../../services/liveRecordings';
import HlsVideoPlayer from '../common/HlsVideoPlayer';
import ReportModal from '../modals/ReportModal';
import { OptionRow } from '../sheets/OptionsSheet';
import { Dialog } from '../ui/Dialog';

interface LiveReplayPlayerProps {
  recording: LiveRecording | null;
  onClose: () => void;
  // Whether it is the viewer's own, which they do not report.
  isMine?: boolean;
}

/** The recording of a live, played upright as it was broadcast. */
export default function LiveReplayPlayer({
  recording,
  onClose,
  isMine = false,
}: LiveReplayPlayerProps) {
  const { t } = useTranslation();
  const [areOptionsOpen, setAreOptionsOpen] = useState(false);
  const [reporting, setReporting] = useState(false);
  const replayUrl = recording?.replayUrl;
  const title = recording?.title || t('live.recording.untitled');

  if (recording && reporting) {
    return (
      <ReportModal
        isOpen
        onClose={() => setReporting(false)}
        targetType="LIVE"
        targetId={recording.id}
      />
    );
  }

  return (
    <Dialog
      isOpen={!!replayUrl}
      onClose={() => {
        setAreOptionsOpen(false);
        onClose();
      }}
      title={
        isMine ? (
          title
        ) : (
          <>
            <h2 className="min-w-0 flex-1 truncate text-lg font-bold tracking-tight text-white">
              {title}
            </h2>
            <button
              type="button"
              aria-label={t('live.more_options')}
              aria-expanded={areOptionsOpen}
              onClick={() => setAreOptionsOpen((open) => !open)}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/10 hover:text-white"
            >
              <MoreHorizontal size={20} aria-hidden />
            </button>
          </>
        )
      }
      ariaLabel={title}
      maxWidth="sm"
      noPadding
    >
      {replayUrl && (
        <div className="relative mx-auto aspect-9/16 max-h-[78dvh] w-full overflow-hidden rounded-b-xl bg-black">
          {areOptionsOpen && (
            <div className="absolute top-2 right-4 z-10 w-fit rounded-xl border border-white/10 bg-surface-elevated shadow-2xl">
              <OptionRow
                icon={Flag}
                label={t('report.title')}
                onClick={() => {
                  setAreOptionsOpen(false);
                  setReporting(true);
                }}
                variant="danger"
              />
            </div>
          )}
          <HlsVideoPlayer
            src={replayUrl}
            hlsUrl={replayUrl}
            poster={recording?.thumbnailUrl ?? undefined}
            controls
            autoPlay
            playsInline
            aria-label={t('live.recording.player_label')}
            className="h-full w-full object-contain"
          />
        </div>
      )}
    </Dialog>
  );
}
