import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import {
  type PlanChangePreview,
  paymentsApi,
} from '../../services/payments.service';
import { profileApi } from '../../services/profile.service';
import { useAuthStore } from '../../stores/authStore';
import {
  apiErrorCode,
  apiErrorMessage,
  isIdentityVerificationRequired,
} from '../../utils/apiErrorMessage';
import { isCachedAnswer } from '../../utils/cachedAnswer';
import {
  promptIdentityVerification,
  reportPaymentError,
} from '../../utils/identityVerification';
import { formatCents } from '../../utils/money';
import { studioProState } from '../../utils/plans';
import { queryKeys } from '../../utils/queryKeys';
import { LoadingSpinner } from '../LoadingStates';
import { Button, Dialog } from '../ui';
import { BUTTON_PAIR } from '../ui/buttonWidth';
import { WithdrawalConsentBox } from './WithdrawalConsent';

type PlanToChangeTo = { id: string; name: string; features?: string[] };

/**
 * Changes the plan of the profile in use for another one. `ask` opens a
 * dialog with what the server says the change means: a higher-priced plan
 * starts today, for the amount shown; a lower-priced one with the next
 * renewal, with nothing to pay until then. Only its button changes the plan.
 */
export function usePlanChange() {
  const queryClient = useQueryClient();
  const [plan, setPlan] = useState<PlanToChangeTo | null>(null);
  const close = useCallback(() => setPlan(null), []);
  // The plan whose charge is still being processed: read again for a while,
  // so the screen shows it once it is paid.
  const [waitingFor, setWaitingFor] = useState<string | null>(null);
  useEffect(() => {
    if (!waitingFor) return;
    let left = PENDING_READS;
    const timer = setInterval(() => {
      const billing = queryClient.getQueryData<{
        subscription?: { planName?: string } | null;
      }>(queryKeys.billingStatus());
      if (billing?.subscription?.planName === waitingFor) {
        void readOwnProfileAgain(queryClient);
        setWaitingFor(null);
        return;
      }
      if (left-- <= 0) {
        setWaitingFor(null);
        return;
      }
      void queryClient.invalidateQueries({
        queryKey: queryKeys.billingStatus(),
      });
    }, PENDING_READ_MS);
    return () => clearInterval(timer);
  }, [waitingFor, queryClient]);
  return {
    ask: setPlan,
    dialog: plan && (
      <PlanChangeDialog plan={plan} onClose={close} onWaiting={setWaitingFor} />
    ),
  };
}

// How often, and how many times, a charge being processed is looked at.
const PENDING_READ_MS = 5_000;
const PENDING_READS = 24;

// What the plan gives is read from the own Profile, in the cache and in the
// session alike.
async function readOwnProfileAgain(queryClient: QueryClient) {
  try {
    const own = await profileApi.getMyProfile();
    // A copy the app kept is of the plan before.
    if (isCachedAnswer(own)) return;
    queryClient.setQueryData(queryKeys.myProfile(), own);
    useAuthStore.getState().setProfile(own.data);
  } catch {
    // The plan already changed; the next load reads it.
  }
}

function PlanChangeDialog({
  plan,
  onClose,
  onWaiting,
}: {
  plan: PlanToChangeTo;
  onClose: () => void;
  onWaiting: (planName: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [consent, setConsent] = useState(false);
  const { data: billing } = useQuery({
    queryKey: queryKeys.billingStatus(),
    queryFn: () => paymentsApi.getBillingStatus(),
    retry: false,
  });
  // Asked each time it opens: what is owed today goes down as the period
  // paid runs out, and is never shown from an earlier answer.
  const {
    data: preview,
    error,
    isFetching,
    refetch,
  } = useQuery<PlanChangePreview>({
    queryKey: ['planChange', plan.id],
    queryFn: () => paymentsApi.previewPlanChange(plan.id),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  // Asking may have brought the plan in line with the provider.
  useEffect(() => {
    if (error)
      queryClient.invalidateQueries({ queryKey: queryKeys.billingStatus() });
  }, [error, queryClient]);

  // The identity is verified first: said with the way to do it.
  const needsIdentity = !!error && isIdentityVerificationRequired(error);
  useEffect(() => {
    if (!needsIdentity) return;
    onClose();
    promptIdentityVerification(t);
  }, [needsIdentity, onClose, t]);

  const mutation = useMutation({
    mutationFn: (shown: PlanChangePreview) =>
      paymentsApi.changePlan(
        shown.direction === 'up'
          ? {
              planId: plan.id,
              direction: 'up',
              amountDueCents: shown.amountDueCents,
              withdrawalConsent: true,
            }
          : { planId: plan.id, direction: 'down' },
      ),
    onSuccess: (
      status: { pending?: boolean; paymentUrl?: string | null },
      shown,
    ) => {
      onClose();
      if (status?.paymentUrl) {
        window.location.href = status.paymentUrl;
        return;
      }
      queryClient.setQueryData(queryKeys.billingStatus(), status);
      if (status?.pending) {
        onWaiting(plan.name);
        toast(t('payments.plan_change.pending', { name: plan.name }));
        return;
      }
      if (shown.direction === 'up') void readOwnProfileAgain(queryClient);
      toast.success(
        t(
          shown.direction === 'up'
            ? 'payments.plan_change.done_now'
            : 'payments.plan_change.done_later',
          { name: plan.name },
        ),
      );
    },
    onError: (err) => {
      // It costs something else by now: shown again, to be accepted again.
      if (apiErrorCode(err) === 'PLAN_CHANGE_OUTDATED') {
        setConsent(false);
        toast.error(apiErrorMessage(err, t, 'payments.plan_change.error'));
        refetch();
        return;
      }
      onClose();
      reportPaymentError(err, t, 'payments.plan_change.error');
      queryClient.invalidateQueries({ queryKey: queryKeys.billingStatus() });
    },
  });

  const money = (cents: number) =>
    formatCents(cents, i18n.language, preview?.currency ?? 'EUR');
  const price =
    preview &&
    t(
      preview.billingInterval === 'year'
        ? 'settings.billing.price_yearly'
        : 'settings.billing.price_monthly',
      { price: money(preview.priceCents) },
    );
  const up = preview?.direction === 'up';
  const title = t('payments.plan_change.title', { name: plan.name });
  // The add-on ends with a plan that includes it, its unused part refunded.
  const endsAddOn =
    !!plan.features?.includes('studio_pro') &&
    studioProState(billing) === 'held';

  return (
    <Dialog
      isOpen
      onClose={() => {
        if (!mutation.isPending) onClose();
      }}
      ariaLabel={title}
      maxWidth="sm"
    >
      <h2 className="mb-2 text-lg font-bold text-white">{title}</h2>
      {isFetching ? (
        <div className="flex justify-center py-6">
          <LoadingSpinner size="md" />
        </div>
      ) : error || !preview ? (
        <p className="text-sm text-white/80" role="alert">
          {apiErrorMessage(error, t, 'payments.plan_change.error')}
        </p>
      ) : (
        <>
          <p className="text-sm text-white/80">
            {up
              ? t('payments.plan_change.explain_now', {
                  name: plan.name,
                  price,
                  today: money(preview.amountDueCents),
                })
              : t('payments.plan_change.explain_later', {
                  name: plan.name,
                  price,
                  held: billing?.subscription?.planName,
                  date: new Date(preview.startsAt).toLocaleDateString(
                    i18n.language,
                    { dateStyle: 'long', timeZone: 'UTC' },
                  ),
                })}
          </p>
          {endsAddOn && (
            <p className="mt-2 text-sm text-white/80">
              {t('pricingPage.add_on.ends_with_plan')}
            </p>
          )}
          {up && (
            <div className="mt-3">
              <WithdrawalConsentBox
                checked={consent}
                onChange={setConsent}
                wording="plan"
              />
            </div>
          )}
        </>
      )}
      <div className={`${BUTTON_PAIR} mt-4`}>
        <Button
          variant="secondary"
          onClick={onClose}
          disabled={mutation.isPending}
        >
          {t('payments.plan_change.keep')}
        </Button>
        <Button
          variant="primary"
          onClick={() => preview && mutation.mutate(preview)}
          disabled={isFetching || !preview || !!error || (up && !consent)}
          isLoading={mutation.isPending}
        >
          {up && preview && !isFetching
            ? t('payments.plan_change.confirm_now', {
                today: money(preview.amountDueCents),
              })
            : t('payments.plan_change.confirm')}
        </Button>
      </div>
    </Dialog>
  );
}
