import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useId, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import {
  type LiveRecording,
  liveRecordingsApi,
} from '../../services/liveRecordings';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { queryKeys } from '../../utils/queryKeys';
import ConfirmModal from '../modals/ConfirmModal';
import { Button } from '../ui';
import { FORM_COLUMN } from '../ui/buttonWidth';
import { Dialog } from '../ui/Dialog';
import { Textarea } from '../ui/Textarea';

// As long as the words of any other post.
const CAPTION_MAX = 2200;

// What shows a recording once it is a post: the author's grids and the feeds.
const SHARED_KEYS = [
  queryKeys.liveRecordings(),
  queryKeys.feed(),
  queryKeys.posts(),
  queryKeys.userPosts(),
  queryKeys.frames(),
  queryKeys.userFrames(),
  queryKeys.profile(),
];

/**
 * What a host does with the recording of their live: share it as a post or
 * delete it, each asked for in a dialog of its own.
 */
export function useRecordingActions({
  onShared,
  onDeleted,
}: {
  onShared: (postId: string | null) => void;
  onDeleted: () => void;
}): {
  share: (recording: LiveRecording) => void;
  askDelete: (recording: LiveRecording) => void;
  /** Whether one of the dialogs is open. */
  isAsking: boolean;
  dialogs: ReactNode;
} {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [toShare, setToShare] = useState<LiveRecording | null>(null);
  const [toDelete, setToDelete] = useState<LiveRecording | null>(null);
  const [caption, setCaption] = useState('');
  const countId = useId();

  const sharing = useMutation({
    mutationFn: (recording: LiveRecording) =>
      liveRecordingsApi.share(recording.id, caption.trim()),
    onSuccess: ({ postId }) => {
      setToShare(null);
      for (const queryKey of SHARED_KEYS) {
        void queryClient.invalidateQueries({ queryKey });
      }
      onShared(postId);
    },
    onError: (error) =>
      toast.error(apiErrorMessage(error, t, 'live.recording.share_failed')),
  });
  const deleting = useMutation({
    mutationFn: (recording: LiveRecording) =>
      liveRecordingsApi.remove(recording.id),
    onSuccess: () => {
      setToDelete(null);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.liveRecordings(),
      });
      onDeleted();
    },
    onError: () => toast.error(t('live.recording.delete_failed')),
  });

  return {
    share: (recording) => {
      setCaption(recording.title ?? '');
      setToShare(recording);
    },
    askDelete: setToDelete,
    isAsking: toShare !== null || toDelete !== null,
    dialogs: (
      <>
        <Dialog
          isOpen={toShare !== null}
          onClose={() => !sharing.isPending && setToShare(null)}
          title={t('live.recording.share_title')}
          maxWidth="sm"
        >
          <form
            className={`${FORM_COLUMN} flex flex-col gap-4`}
            onSubmit={(event) => {
              event.preventDefault();
              if (toShare) sharing.mutate(toShare);
            }}
          >
            <p className="text-center text-sm text-white/80">
              {t('live.recording.share_what')}
            </p>
            <div>
              <Textarea
                label={t('live.recording.caption_label')}
                value={caption}
                maxLength={CAPTION_MAX}
                aria-describedby={countId}
                onChange={(event) => setCaption(event.target.value)}
              />
              <p
                id={countId}
                className="mt-1 text-right text-xs tabular-nums text-white/60"
              >
                {caption.length} / {CAPTION_MAX}
              </p>
            </div>
            <Button
              type="submit"
              className="mx-auto w-44"
              isLoading={sharing.isPending}
              disabled={sharing.isPending}
            >
              {t('live.recording.share')}
            </Button>
          </form>
        </Dialog>
        <ConfirmModal
          isOpen={toDelete !== null}
          onClose={() => !deleting.isPending && setToDelete(null)}
          onConfirm={() => toDelete && deleting.mutate(toDelete)}
          title={t('live.recording.delete_confirm_title')}
          message={t('live.recording.delete_confirm_message')}
          confirmText={t('live.recording.delete')}
          isLoading={deleting.isPending}
        />
      </>
    ),
  };
}
