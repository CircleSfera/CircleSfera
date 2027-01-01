import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, Send } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { adminApi } from '../../services/admin.service';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { queryKeys } from '../../utils/queryKeys';
import ConfirmModal from '../modals/ConfirmModal';
import { Button } from '../ui';
import { BUTTON_FIT } from '../ui/buttonWidth';
import { SegmentedControl } from '../ui/SegmentedControl';
import { adminToast } from './adminToast';

const CARD =
  'mx-auto flex w-fit max-w-full flex-col items-center gap-3 rounded-2xl border border-white/10 bg-white/5 p-4 text-center';

// How many are written to at a time. The last is the most the server takes.
const GROUPS = [10, 50, 200];

/** The groups there are people for: the last is everyone when they fit. */
const groupsFor = (waiting: number) => [
  ...new Set(GROUPS.map((size) => Math.min(size, waiting))),
];

/**
 * Tells those of the Waitlist still waiting that they can create their account,
 * sooner than they are told on their own: in groups, those who have waited
 * longest first. While sign-ups are closed they are invited before
 * everyone else. Not there once everyone knows.
 */
export default function WaitlistOpening() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [isConfirming, setIsConfirming] = useState(false);
  const [chosen, setChosen] = useState<number>();
  const { data, errorUpdateCount, isFetching, refetch } = useQuery({
    queryKey: queryKeys.admin('waitlist', 'opening'),
    queryFn: () => adminApi.getWaitlistOpening().then((res) => res.data),
  });

  const tell = useMutation({
    mutationFn: (count: number) =>
      adminApi.tellWaitlistOpen(count).then((res) => res.data),
    onSuccess: ({ told, failed }) => {
      if (failed) adminToast(t('admin.waitlist.opening.stopped'), 'error');
      else {
        adminToast(
          t('admin.waitlist.opening.told', { count: told }),
          'success',
        );
      }
    },
    onError: (err) =>
      adminToast(
        apiErrorMessage(err, t, 'admin.waitlist.opening.error'),
        'error',
      ),
    onSettled: () => {
      setIsConfirming(false);
      queryClient.invalidateQueries({ queryKey: queryKeys.admin('waitlist') });
    },
  });

  // Still there while it is asked again.
  if (!data && errorUpdateCount > 0) {
    return (
      <div className={CARD}>
        <p className="max-w-64 text-balance text-sm text-white/80" role="alert">
          {t('admin.waitlist.opening.load_failed')}
        </p>
        <Button
          variant="secondary"
          className={BUTTON_FIT}
          isLoading={isFetching}
          onClick={() => void refetch()}
        >
          <RefreshCw size={16} aria-hidden />
          {t('admin.creatives.retry')}
        </Button>
      </div>
    );
  }
  if (!data || data.waiting === 0) return null;
  const { open, waiting } = data;
  const groups = groupsFor(waiting);
  // Few at first while they are invited; as many as fit once it is open.
  const usual = open ? groups[groups.length - 1] : groups[0];
  const group = chosen && groups.includes(chosen) ? chosen : usual;
  const message =
    group < waiting
      ? t('admin.waitlist.opening.confirm_first', {
          count: group,
          left: waiting - group,
        })
      : t('admin.waitlist.opening.confirm_all', { count: group });

  return (
    <div className={CARD}>
      <p className="max-w-64 text-balance text-sm text-white/80">
        {t(
          open
            ? 'admin.waitlist.opening.waiting'
            : 'admin.waitlist.opening.invite_waiting',
          { count: waiting },
        )}
      </p>
      {groups.length > 1 && (
        <SegmentedControl
          id="waitlist-group"
          label={t('admin.waitlist.opening.group')}
          items={groups.map((size) => ({
            value: String(size),
            label: String(size),
          }))}
          value={String(group)}
          onChange={(size) => setChosen(Number(size))}
        />
      )}
      <Button
        variant="secondary"
        className={BUTTON_FIT}
        onClick={() => setIsConfirming(true)}
      >
        <Send size={16} aria-hidden />
        {t(
          open
            ? 'admin.waitlist.opening.button'
            : 'admin.waitlist.opening.invite_button',
        )}
      </Button>
      <ConfirmModal
        isOpen={isConfirming}
        onClose={() => setIsConfirming(false)}
        onConfirm={() => tell.mutate(group)}
        title={t(
          open
            ? 'admin.waitlist.opening.confirm_title'
            : 'admin.waitlist.opening.invite_title',
        )}
        message={
          open
            ? message
            : `${message} ${t('admin.waitlist.opening.invite_note')}`
        }
        confirmText={t('admin.waitlist.opening.confirm')}
        cancelText={t('admin.shared.cancel')}
        isLoading={tell.isPending}
        isDestructive={false}
      />
    </div>
  );
}
