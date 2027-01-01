import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  canShareRecording,
  type LiveRecording,
  liveRecordingsApi,
} from '../../services/liveRecordings';
import { queryKeys } from '../../utils/queryKeys';
import { buttonLook } from '../ui/buttonLook';
import { BUTTON_STACK } from '../ui/buttonWidth';
import RecordingDownload from './RecordingDownload';
import { useRecordingActions } from './useRecordingActions';

// How often the summary asks whether the recording is ready.
const POLL_MS = 5000;

/**
 * On the summary of a live that ended: what became of its recording and,
 * once it is ready, what its host does with it: share it as a post, download
 * it or delete it. Left alone, it stays in the host's archive for 30 days.
 */
export default function LiveRecordingChoice({
  streamId,
}: {
  streamId: string;
}) {
  const { t } = useTranslation();
  const [outcome, setOutcome] = useState<
    { shared: string | null } | 'deleted' | null
  >(null);
  const { share, askDelete, dialogs } = useRecordingActions({
    onShared: (postId) => setOutcome({ shared: postId }),
    onDeleted: () => setOutcome('deleted'),
  });

  const { data: recording } = useQuery<LiveRecording>({
    queryKey: queryKeys.liveRecording(streamId),
    queryFn: () => liveRecordingsApi.get(streamId),
    refetchInterval: (query) => {
      const status = query.state.data?.recordingStatus;
      return status === 'RECORDING' || status === 'PROCESSING'
        ? POLL_MS
        : false;
    },
  });

  if (!recording || (recording.recordingStatus === 'NONE' && !outcome)) {
    return null;
  }

  let line: string;
  if (outcome === 'deleted') line = t('live.recording.deleted');
  else if (outcome) line = t('live.recording.shared');
  else if (recording.recordingStatus === 'SKIPPED_LIMIT')
    line = t('live.recording.not_recorded_limit');
  else if (recording.recordingStatus === 'FAILED')
    line = t('live.recording.not_recorded_failed');
  else if (recording.recordingStatus === 'READY')
    line = t('live.recording.ready', { count: recording.daysLeft ?? 30 });
  else line = t('live.recording.preparing');

  const sharedAs = outcome && outcome !== 'deleted' ? outcome.shared : null;

  return (
    <section
      aria-label={t('live.recording.title')}
      className="flex w-full flex-col gap-3"
    >
      <p className="text-center text-sm text-white/80" aria-live="polite">
        {line}
      </p>
      {sharedAs && (
        <Link
          to={`/p/${sharedAs}`}
          className={`button-alone ${buttonLook('primary')}`}
        >
          {t('live.recording.see_post')}
        </Link>
      )}
      {recording.recordingStatus === 'READY' &&
        !outcome &&
        !canShareRecording(recording) && (
          <p className="text-center text-sm text-white/60">
            {t('live.recording.not_shareable')}
          </p>
        )}
      {recording.recordingStatus === 'READY' && !outcome && (
        <div className={`${BUTTON_STACK} mx-auto`}>
          {canShareRecording(recording) && (
            <button
              type="button"
              onClick={() => share(recording)}
              className={buttonLook('primary')}
            >
              {t('live.recording.share')}
            </button>
          )}
          {recording.replayUrl && (
            <RecordingDownload
              replayUrl={recording.replayUrl}
              className={buttonLook('secondary')}
            />
          )}
          <button
            type="button"
            onClick={() => askDelete(recording)}
            className={buttonLook('danger')}
          >
            {t('live.recording.delete')}
          </button>
        </div>
      )}
      {dialogs}
    </section>
  );
}
