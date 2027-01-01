import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { paymentsApi } from '../../services/payments.service';
import { useAuthStore } from '../../stores/authStore';
import type { PlatformPlanDto } from '../../types';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { formatCents } from '../../utils/money';
import { type HeldSubscription, plansToChangeTo } from '../../utils/plans';
import { queryKeys } from '../../utils/queryKeys';
import { usePlanChange } from '../payments/PlanChange';
import { Button } from '../ui';

const PANEL =
  'mt-3 rounded-xl border border-white/5 bg-white/[0.02] p-4 space-y-3';

// The plans the one held can be changed for, or the one that comes with the
// next renewal and the way to keep the one held instead. Nothing when there
// is no other plan for this profile.
export default function PlanOptions({
  subscription,
}: {
  subscription: HeldSubscription;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const accountType = useAuthStore((state) => state.profile?.accountType);
  const change = usePlanChange();
  const { data: plans } = useQuery<PlatformPlanDto[]>({
    queryKey: queryKeys.platformPlans(),
    queryFn: paymentsApi.getPlans,
    enabled: !!subscription.changeable,
  });

  const keep = useMutation({
    mutationFn: () => paymentsApi.keepPlan(),
    onSuccess: (status) => {
      queryClient.setQueryData(queryKeys.billingStatus(), status);
      toast.success(
        t('settings.billing.change.kept', { plan: subscription.planName }),
      );
    },
    onError: (error) => {
      toast.error(apiErrorMessage(error, t, 'payments.plan_change.error'));
      queryClient.invalidateQueries({ queryKey: queryKeys.billingStatus() });
    },
  });

  const yearly = subscription.billingInterval === 'year';
  const priceOf = (cents: number, currency?: string) =>
    t(
      yearly
        ? 'settings.billing.price_yearly'
        : 'settings.billing.price_monthly',
      { price: formatCents(cents, i18n.language, currency || 'EUR') },
    );

  const options = plansToChangeTo(subscription, plans, accountType);
  // Cancelled, no other plan comes unless it is resumed.
  const next = subscription.cancelAtPeriodEnd ? null : subscription.nextPlan;

  // The dialog stays whatever the plan turns out to be meanwhile: it may be
  // saying why the change was refused.
  return (
    <>
      {change.dialog}
      {next ? (
        <div className={PANEL} data-testid="next-plan">
          <p className="text-sm text-white/80">
            {t('settings.billing.change.coming', {
              plan: subscription.planName,
              next: next.name,
              price: priceOf(next.priceCents ?? 0, subscription.currency),
              date: new Date(subscription.currentPeriodEnd).toLocaleDateString(
                i18n.language,
                { dateStyle: 'long', timeZone: 'UTC' },
              ),
            })}
          </p>
          <Button
            variant="secondary"
            onClick={() => keep.mutate()}
            isLoading={keep.isPending}
            className="button-alone"
          >
            {t('settings.billing.change.keep', { plan: subscription.planName })}
          </Button>
        </div>
      ) : options.length > 0 ? (
        <div className={PANEL} data-testid="plan-options">
          <h3 className="text-sm font-semibold text-white">
            {t('settings.billing.change.title')}
          </h3>
          <ul className="space-y-3">
            {options.map((plan) => (
              <li
                key={plan.id}
                className="flex flex-wrap items-center justify-between gap-3"
              >
                <div>
                  <p className="text-sm font-semibold text-white">
                    {plan.name}
                  </p>
                  <p className="text-xs text-white/60">
                    {priceOf(
                      (yearly ? plan.yearlyPriceCents : plan.priceCents) ?? 0,
                      plan.currency,
                    )}
                  </p>
                </div>
                <Button variant="secondary" onClick={() => change.ask(plan)}>
                  {t('payments.plan_change.open', { name: plan.name })}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}
