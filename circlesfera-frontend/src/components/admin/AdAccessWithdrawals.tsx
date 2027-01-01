import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { creativeReviewApi } from '../../services/creativeReview.service';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { formatDay } from '../../utils/format';
import { queryKeys } from '../../utils/queryKeys';
import ConfirmModal from '../modals/ConfirmModal';
import { Button } from '../ui';
import { AdminEmptyState } from './AdminEmptyState';
import {
  ADMIN_PAGE_LIST_STATE,
  ADMIN_PAGE_ROW,
  AdminListRow,
} from './AdminList';
import { AdminListSkeleton } from './AdminSkeletons';
import { Pagination } from './AdminTable';
import { adminToast } from './adminToast';
import { usePageInRange } from './usePageInRange';

const PAGE_SIZE = 20;

// Who has no access to advertising because staff withdrew it, and the way to
// give it back.
export default function AdAccessWithdrawals() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [restoring, setRestoring] = useState<string | null>(null);

  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: queryKeys.admin('creatives', 'withdrawals', page),
    queryFn: () => creativeReviewApi.withdrawals(page, PAGE_SIZE),
  });
  usePageInRange(page, isFetching ? undefined : data?.meta, setPage);

  const restore = useMutation({
    mutationFn: (id: string) => creativeReviewApi.restore(id),
    onSuccess: () => {
      adminToast(t('admin.creatives.access.restored'), 'success');
      setRestoring(null);
    },
    onError: (error) =>
      adminToast(
        apiErrorMessage(error, t, 'admin.creatives.access.failed'),
        'error',
      ),
    // Refused, somebody else may have given it back.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.admin('creatives') }),
  });

  const rows = data?.data ?? [];
  if (rows.length === 0) {
    return (
      <div className={ADMIN_PAGE_LIST_STATE}>
        {isLoading ? (
          <AdminListSkeleton rows={4} />
        ) : isError ? (
          <AdminEmptyState
            icon={RefreshCw}
            title={t('admin.creatives.access.load_failed')}
            action={
              <Button
                variant="secondary"
                isLoading={isFetching}
                onClick={() => void refetch()}
              >
                {t('admin.creatives.retry')}
              </Button>
            }
          />
        ) : (
          <AdminEmptyState
            icon={CheckCircle}
            title={t('admin.creatives.access.empty')}
          />
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {rows.map((row) => (
        <AdminListRow
          key={row.id}
          className={ADMIN_PAGE_ROW}
          title={
            row.username
              ? `@${row.username}`
              : t('admin.creatives.access.no_profile')
          }
          subtitle={t(`adAccess.reasons.${row.reason}`)}
          meta={
            <>
              <span>
                {t('admin.creatives.access.since', {
                  date: formatDay(row.withdrawnAt, i18n.language),
                })}
              </span>
              <span className="w-full break-words text-white/80">
                {row.explanation}
              </span>
            </>
          }
          actionBeside
          primaryAction={
            <Button variant="secondary" onClick={() => setRestoring(row.id)}>
              {t('admin.creatives.access.restore')}
            </Button>
          }
        />
      ))}
      <Pagination meta={data?.meta} onPageChange={setPage} />
      <ConfirmModal
        isOpen={restoring !== null}
        isDestructive={false}
        isLoading={restore.isPending}
        title={t('admin.creatives.access.restore_title')}
        message={t('admin.creatives.access.restore_message')}
        confirmText={t('admin.creatives.access.restore_confirm')}
        onClose={() => setRestoring(null)}
        onConfirm={() => restoring && restore.mutate(restoring)}
      />
    </div>
  );
}
