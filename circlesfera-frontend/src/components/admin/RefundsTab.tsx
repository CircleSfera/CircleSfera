import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Undo2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  type AdminHandRefund,
  adminApi,
  type SettleRefund,
} from '../../services/admin.service';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { formatDay } from '../../utils/format';
import { formatCents } from '../../utils/money';
import { queryKeys } from '../../utils/queryKeys';
import { Button } from '../ui';
import { AdminEmptyState } from './AdminEmptyState';
import {
  ADMIN_PAGE_LIST_STATE,
  ADMIN_PAGE_ROW,
  ADMIN_ROW_ACTIONS,
  AdminListRow,
} from './AdminList';
import { AdminPageHeader } from './AdminPageHeader';
import { AdminListSkeleton } from './AdminSkeletons';
import { Pagination } from './AdminTable';
import { SettleRefundDialog } from './SettleRefundDialog';
import { StripeLink } from './StripeLink';
import { isStepUpCancelled, useAdminStepUp } from './useAdminStepUp';
import { usePageInRange } from './usePageInRange';

// The refunds of promotions and campaigns that could not be made on their
// own. Staff give the money back outside and write it down here.
export default function RefundsTab({
  onToast,
}: {
  onToast: (message: string, type: 'success' | 'error') => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const stepUp = useAdminStepUp();
  const [page, setPage] = useState(1);
  const [settling, setSettling] = useState<AdminHandRefund | null>(null);

  const { data, isLoading, isError, isFetching } = useQuery({
    queryKey: queryKeys.admin('refunds', page),
    queryFn: () => adminApi.getHandRefunds(page, 20).then((res) => res.data),
  });
  usePageInRange(page, isFetching ? undefined : data?.meta, setPage);

  const settle = useMutation({
    mutationFn: ({
      refund,
      settled,
    }: {
      refund: AdminHandRefund;
      settled: SettleRefund;
    }) =>
      stepUp.run(() =>
        adminApi.settleHandRefund(refund.kind, refund.id, settled),
      ),
    onSuccess: (_, { refund }) => {
      // Only its own dialog: another may have been opened meanwhile.
      setSettling((open) => (open?.id === refund.id ? null : open));
      onToast(t('admin.refunds.settled'), 'success');
    },
    onError: (err) => {
      if (isStepUpCancelled(err)) return;
      onToast(apiErrorMessage(err, t, 'admin.refunds.settle_failed'), 'error');
    },
    // Read again also when it failed: somebody else may have settled it.
    onSettled: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.admin('refunds'),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.admin('overview', 'refunds'),
      });
    },
  });

  const hasRows = !isLoading && !isError && !!data?.data.length;

  return (
    <div className="space-y-2.5">
      <AdminPageHeader
        title={t('admin.refunds.title')}
        subtitle={t('admin.refunds.subtitle')}
      />

      {/* Each row is a card of its own; a list with no rows gets one card. */}
      <div className={hasRows ? undefined : ADMIN_PAGE_LIST_STATE}>
        {isLoading ? (
          <AdminListSkeleton rows={6} />
        ) : isError || !data ? (
          <AdminEmptyState
            icon={Undo2}
            title={t('admin.refunds.load_failed')}
          />
        ) : data.data.length === 0 ? (
          <AdminEmptyState
            icon={Undo2}
            title={t('admin.refunds.empty_title')}
            description={t('admin.refunds.empty_description')}
          />
        ) : (
          <div className="space-y-3">
            {data.data.map((refund) => (
              <AdminListRow
                className={ADMIN_PAGE_ROW}
                key={refund.id}
                title={formatCents(
                  refund.amountCents,
                  i18n.language,
                  refund.currency,
                )}
                subtitle={refund.payer?.email ?? t('admin.refunds.no_account')}
                meta={
                  <>
                    <span>{t(`admin.refunds.kinds.${refund.kind}`)}</span>
                    <span>
                      {t('admin.refunds.since', {
                        date: formatDay(refund.since, i18n.language),
                      })}
                    </span>
                    {refund.refundedCents > 0 && (
                      <span>
                        {t('admin.refunds.refunded', {
                          amount: formatCents(
                            refund.refundedCents,
                            i18n.language,
                            refund.currency,
                          ),
                        })}
                      </span>
                    )}
                    {refund.transferredCents > 0 && (
                      <span>
                        {t('admin.refunds.transferred', {
                          amount: formatCents(
                            refund.transferredCents,
                            i18n.language,
                            refund.currency,
                          ),
                        })}
                      </span>
                    )}
                    {refund.takenBackCents > 0 && (
                      <span>
                        {t('admin.refunds.taken_back', {
                          amount: formatCents(
                            refund.takenBackCents,
                            i18n.language,
                            refund.currency,
                          ),
                        })}
                      </span>
                    )}
                    <span className="w-full text-white/80">
                      {refund.reason === 'REFUNDED_OUTSIDE' &&
                      refund.amountCents === 0
                        ? t('admin.refunds.covered')
                        : t(`admin.refunds.reasons.${refund.reason}`)}
                    </span>
                  </>
                }
                actionBeside
                primaryAction={
                  <div className={ADMIN_ROW_ACTIONS}>
                    {refund.stripePaymentIntentId && (
                      <StripeLink
                        page="payments"
                        id={refund.stripePaymentIntentId}
                        label={t('admin.refunds.open_in_stripe')}
                      />
                    )}
                    {refund.canSettle && (
                      <Button
                        variant="secondary"
                        onClick={() => setSettling(refund)}
                      >
                        {t('admin.refunds.settle')}
                      </Button>
                    )}
                  </div>
                }
              />
            ))}
          </div>
        )}
      </div>

      {data && data.data.length > 0 && (
        <Pagination meta={data.meta} onPageChange={setPage} />
      )}

      {settling && (
        <SettleRefundDialog
          key={settling.id}
          // As it is now: what is owed may have changed since it was opened.
          refund={data?.data.find(({ id }) => id === settling.id) ?? settling}
          saving={settle.isPending}
          onClose={() => setSettling(null)}
          onSettle={(settled) => settle.mutate({ refund: settling, settled })}
        />
      )}
      {stepUp.dialog}
    </div>
  );
}
