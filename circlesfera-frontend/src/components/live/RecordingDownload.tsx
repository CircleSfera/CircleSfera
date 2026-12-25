import { useMutation } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { recordingFile } from '../../services/liveRecordings';
import { isNativeApp } from '../../services/mediaGrants';
import { saveVideo } from '../../utils/saveVideo';

/** Downloads a recording as one video, on the web and in the native apps. */
export default function RecordingDownload({
  replayUrl,
  className,
  children,
}: {
  replayUrl: string;
  className: string;
  // An icon, in the place of the word.
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const file = recordingFile(replayUrl);
  const saving = useMutation({
    mutationFn: () => saveVideo(file),
    onError: () => toast.error(t('live.recording.download_failed')),
  });
  const label = t('live.recording.download');
  if (isNativeApp()) {
    return (
      <button
        type="button"
        aria-label={label}
        aria-busy={saving.isPending}
        disabled={saving.isPending}
        onClick={() => saving.mutate()}
        className={className}
      >
        {children ??
          (saving.isPending ? t('live.recording.downloading') : label)}
      </button>
    );
  }
  return (
    <a href={file} download aria-label={label} className={className}>
      {children ?? label}
    </a>
  );
}
