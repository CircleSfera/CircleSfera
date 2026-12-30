import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { paymentsApi } from '../../services/payments.service';
import { reportPaymentError } from '../../utils/identityVerification';
import { formatCents } from '../../utils/money';
import { studioProState } from '../../utils/plans';
import { Button } from '../ui';
import { BUTTON_GROUP } from '../ui/buttonWidth';
import PlanWithdrawal from './PlanWithdrawal';

type Subscription = {
  status: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  // What each period is charged, and how often: by the month or the year.
  priceCents?: number | null;
  billingInterval?: string | null;
  currency?: string | null;
  // The last moment to withdraw from it, within 14 days of buying it.
  withdrawableUntil?: string | null;
};

interface StudioProBillingProps {
  billingStatus: {
    studioPro?: {
      includedInPlan?: boolean;
      subscription?: Subscription | null;
    };
  } | null;
}

// A cancelled add-on can be resumed while it is in force.
const RESUMABLE = ['ACTIVE', 'TRIALING'];
const CANCELLABLE = ['ACTIVE', 'TRIALING', 'PAST_DUE'];

// The Edits Studio Pro add-on of the Profile in use: held beside its plan,
// cancelled and resumed on its own, or included with the plan. Nothing is
// shown when the Profile has neither.
export default function StudioProBilling({
  billingStatus,
}: StudioProBillingProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const state = studioProState(billingStatus);
  const subscription = billingStatus?.studioPro?.subscription ?? null;

  const cancel = useMutation({
    mutationFn: () => paymentsApi.cancelStudioPro(),
    onSuccess: () => {
      setConfirmingCancel(false);
      toast.success(t('settings.billing.studio_pro.cancel_done'));
    },
    onError: () => toast.error(t('settings.billing.studio_pro.cancel_error')),
    // Asked again rather than taken from the answer: the plan's own
    // cancel may answer at the same time.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['billingStatus'] }),
  });

  const resume = useMutation({
    mutationFn: () => paymentsApi.resumeStudioPro(),
    onSuccess: () => {
      toast.success(t('settings.billing.studio_pro.resume_done'));
    },
    onError: (error) =>
      reportPaymentError(error, t, 'settings.billing.studio_pro.resume_error'),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ['billingStatus'] }),
  });

  if (state === 'none' && !subscription) return null;

  const date = (value: string) =>
    new Date(value).toLocaleDateString(i18n.language, {
      dateStyle: 'long',
      timeZone: 'UTC',
    });

  return (
    <div
      className="mt-3 rounded-xl border border-white/5 bg-white/[0.02] p-4 space-y-3"
      data-testid="studio-pro-billing"
    >
      <div>
        <h3 className="text-base font-semibold text-white">
          {t('settings.billing.studio_pro.title')}
        </h3>
        {state === 'included' ? (
          <p className="text-xs text-white/60 mt-1">
            {t('settings.billing.studio_pro.included')}
          </p>
        ) : subscription ? (
          <p className="text-xs text-white/60 mt-1">
            {t(`settings.billing.status_${subscription.status.toLowerCase()}`, {
              defaultValue: subscription.status,
            })}
            {' · '}
            {subscription.cancelAtPeriodEnd
              ? t('settings.billing.cancels_on')
              : t('settings.billing.renews_on')}{' '}
            {date(subscription.currentPeriodEnd)}
          </p>
        ) : null}
        {state !== 'included' && subscription && !!subscription.priceCents && (
          <p
            className="text-xs text-white/60 mt-1"
            data-testid="studio-pro-price"
          >
            {t(
              subscription.billingInterval === 'year'
                ? 'settings.billing.price_yearly'
                : 'settings.billing.price_monthly',
              {
                price: formatCents(
                  subscription.priceCents,
                  i18n.language,
                  subscription.currency || 'EUR',
                ),
              },
            )}
          </p>
        )}
      </div>

      {subscription &&
        CANCELLABLE.includes(subscription.status) &&
        !subscription.cancelAtPeriodEnd &&
        (confirmingCancel ? (
          <div className="space-y-3">
            <p className="text-sm text-white">
              {t('settings.billing.studio_pro.cancel_confirm', {
                date: date(subscription.currentPeriodEnd),
              })}
            </p>
            <div className={BUTTON_GROUP}>
              <Button
                variant="danger"
                onClick={() => cancel.mutate()}
                isLoading={cancel.isPending}
                className="self-start"
              >
                {t('settings.billing.studio_pro.cancel_confirm_button')}
              </Button>
              <Button
                variant="secondary"
                onClick={() => setConfirmingCancel(false)}
                disabled={cancel.isPending}
                className="self-start"
              >
                {t('settings.billing.studio_pro.keep')}
              </Button>
            </div>
          </div>
        ) : (
          <Button
            variant="secondary"
            onClick={() => setConfirmingCancel(true)}
            className="button-alone"
          >
            {t('settings.billing.studio_pro.cancel')}
          </Button>
        ))}

      {subscription?.withdrawableUntil && (
        <PlanWithdrawal
          name={t('settings.billing.studio_pro.title')}
          until={subscription.withdrawableUntil}
          withdraw={() => paymentsApi.withdrawStudioPro()}
        />
      )}

      {subscription &&
        RESUMABLE.includes(subscription.status) &&
        subscription.cancelAtPeriodEnd &&
        new Date(subscription.currentPeriodEnd).getTime() > Date.now() &&
        // Not resumed beside a plan that already includes it.
        !billingStatus?.studioPro?.includedInPlan && (
          <div className="space-y-3">
            <p className="text-sm text-white/80">
              {t('settings.billing.studio_pro.resume_hint', {
                date: date(subscription.currentPeriodEnd),
              })}
            </p>
            <Button
              variant="primary"
              onClick={() => resume.mutate()}
              isLoading={resume.isPending}
              className="button-alone"
            >
              {t('settings.billing.studio_pro.resume')}
            </Button>
          </div>
        )}
    </div>
  );
}
