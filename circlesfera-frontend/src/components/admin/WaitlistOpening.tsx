import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { adminApi } from '../../services/admin.service';
import ConfirmModal from '../modals/ConfirmModal';
import { Button } from '../ui';
import { BUTTON_FIT } from '../ui/buttonWidth';
import { adminToast } from './adminToast';

/**
 * Tells the Waitlist that accounts can be created: how many are still to be
 * told, and the button that writes to them. Not there once everyone knows.
 */
export default function WaitlistOpening() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [isConfirming, setIsConfirming] = useState(false);
  const { data } = useQuery({
    queryKey: ['admin', 'waitlist', 'opening'],
    queryFn: () => adminApi.getWaitlistOpening().then((res) => res.data),
  });

  const tell = useMutation({
    mutationFn: () => adminApi.tellWaitlistOpen().then((res) => res.data),
    onSuccess: ({ told, failed }) => {
      if (failed) adminToast(t('admin.waitlist.opening.stopped'), 'error');
      else {
        adminToast(
          t('admin.waitlist.opening.told', { count: told }),
          'success',
        );
      }
    },
    onError: () => adminToast(t('admin.waitlist.opening.error'), 'error'),
    onSettled: () => {
      setIsConfirming(false);
      queryClient.invalidateQueries({ queryKey: ['admin', 'waitlist'] });
    },
  });

  if (!data || data.waiting === 0) return null;
  const { open, waiting, next } = data;

  return (
    <div className="mx-auto flex w-fit max-w-full flex-col items-center gap-3 rounded-2xl border border-white/10 bg-white/5 p-4 text-center">
      <p className="max-w-56 text-balance text-sm text-white/80">
        {open
          ? t('admin.waitlist.opening.waiting', { count: waiting })
          : t('admin.waitlist.opening.closed')}
      </p>
      {open && (
        <Button
          variant="secondary"
          className={BUTTON_FIT}
          onClick={() => setIsConfirming(true)}
        >
          <Send size={16} aria-hidden />
          {t('admin.waitlist.opening.button')}
        </Button>
      )}
      <ConfirmModal
        isOpen={isConfirming}
        onClose={() => setIsConfirming(false)}
        onConfirm={() => tell.mutate()}
        title={t('admin.waitlist.opening.confirm_title')}
        message={
          next < waiting
            ? t('admin.waitlist.opening.confirm_first', {
                count: next,
                left: waiting - next,
              })
            : t('admin.waitlist.opening.confirm_all', { count: next })
        }
        confirmText={t('admin.waitlist.opening.confirm')}
        cancelText={t('admin.shared.cancel')}
        isLoading={tell.isPending}
        isDestructive={false}
      />
    </div>
  );
}
