import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Award,
  BadgeCheck,
  CheckCircle2,
  Loader2,
  Shield,
  Zap,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { paymentsApi } from '../../services/payments.service';
import { useAuthStore } from '../../stores/authStore';
import type { PlatformPlanDto } from '../../types';
import {
  apiErrorMessage,
  isIdentityVerificationRequired,
} from '../../utils/apiErrorMessage';
import { promptIdentityVerification } from '../../utils/identityVerification';
import { formatCents } from '../../utils/money';
import { planFeatureLabel } from '../../utils/planFeatures';
import {
  type HeldSubscription,
  heldPlan,
  isAddOnPlan,
  planFitsProfile,
  planOfLevel,
  plansToChangeTo,
  studioProState,
} from '../../utils/plans';
import { queryKeys } from '../../utils/queryKeys';
import { sellsInApp } from '../../utils/sellsInApp';
import { OtherPlanHeld } from '../payments/OtherPlanHeld';
import { usePlanChange } from '../payments/PlanChange';
import {
  useWithdrawalConsent,
  type WithdrawalConsentGiven,
} from '../payments/WithdrawalConsent';
import { Button, Card } from '../ui';

interface Props {
  onToast: (msg: string, type: 'success' | 'error' | 'info') => void;
}

interface BillingStatus {
  hasActiveSubscription?: boolean;
  subscription?: HeldSubscription & { status?: string };
  studioPro?: {
    includedInPlan?: boolean;
    subscription?: { status?: string } | null;
  };
}

// The platform plans: the one of the Profile in use, and the others it can
// take.
export default function CreatorPlansTab({ onToast }: Props) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const profile = useAuthStore((state) => state.profile);

  const currentLevel = profile?.verificationLevel || 'BASIC';

  const { data: plans, isLoading: isLoadingPlans } = useQuery<
    PlatformPlanDto[]
  >({
    queryKey: queryKeys.platformPlans(),
    queryFn: paymentsApi.getPlans,
  });

  const { data: billingStatus } = useQuery<BillingStatus>({
    queryKey: queryKeys.billingStatus(),
    queryFn: paymentsApi.getBillingStatus,
    retry: false,
  });

  // Before paying: the consent to start at once and the acknowledgement of
  // losing the withdrawal right.
  const consent = useWithdrawalConsent('plan');
  const checkoutMutation = useMutation({
    mutationFn: ({
      planId,
      given,
    }: {
      planId: string;
      given: WithdrawalConsentGiven;
    }) => paymentsApi.createSubscriptionCheckout(planId, 'MONTHLY', given),
    onSuccess: (data) => {
      if (data?.url) window.location.href = data.url;
    },
    onError: (err: unknown) => {
      if (isIdentityVerificationRequired(err)) {
        promptIdentityVerification(t);
        return;
      }
      onToast(apiErrorMessage(err, t, 'creator.plans.error_checkout'), 'error');
    },
  });

  const getTierIcon = (name: string) => {
    const lower = name.toLowerCase();
    if (lower === 'plus')
      return <BadgeCheck className="text-brand-blue" size={20} />;
    if (lower === 'creator')
      return <Award className="text-brand-primary-text" size={20} />;
    if (lower === 'business')
      return <Shield className="text-brand-accent" size={20} />;
    return <Zap className="text-brand-primary-text" size={20} />;
  };

  const held = heldPlan(billingStatus);
  // The plans the one held can be changed for, as the server would.
  const change = usePlanChange();
  const changeableTo = plansToChangeTo(
    billingStatus?.subscription,
    plans,
    profile?.accountType,
  );
  // The plan of the subscription when there is one; otherwise the plan the
  // level stands for.
  const isTierActive = (plan: PlatformPlanDto) => {
    // The add-on is held beside the plan, never as it.
    if (isAddOnPlan(plan)) return studioProState(billingStatus) === 'held';
    if (held) return held.planName.toLowerCase() === plan.name.toLowerCase();
    return planOfLevel(currentLevel, plans)?.id === plan.id;
  };

  const currentPlanLabel =
    billingStatus?.subscription?.planName ||
    (currentLevel === 'BASIC' ? t('creator.plans.free_plan') : currentLevel);

  if (isLoadingPlans) {
    return (
      <div className="flex flex-col items-center justify-center py-16 gap-3">
        <Loader2 className="animate-spin text-brand-primary-text" size={32} />
        <p className="text-white/60 text-sm">
          {t('creator.plans.loading_plans')}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-8">
      {consent.dialog}
      {change.dialog}
      <div className="space-y-6">
        <Card
          variant="glass"
          className="mx-auto p-4 flex w-fit max-w-full flex-col sm:flex-row sm:items-center gap-4 sm:gap-10"
        >
          <div className="min-w-0">
            <p className="text-xs text-white/60">
              {t('creator.plans.subscription_status')}
            </p>
            <h2 className="mt-0.5 text-base font-semibold text-white tracking-tight">
              {t('creator.plans.current_plan', {
                plan: currentPlanLabel,
              })}
            </h2>
          </div>

          {/* Billing is handled on the web only: not in the apps. The plan
              is managed, cancelled or withdrawn from in the app, in
              Settings → Subscription, never in the provider's portal. */}
          {sellsInApp() && (
            <Button
              variant="primary"
              onClick={() => {
                if (!held && currentLevel === 'BASIC') {
                  onToast(t('creator.plans.select_plan_start'), 'success');
                } else {
                  navigate('/accounts/billing');
                }
              }}
              className="shrink-0 self-start sm:self-auto"
            >
              {t('creator.plans.manage_subscription')}
            </Button>
          )}
        </Card>

        {/* Pricing Tiers Grid */}
        <div className="flex flex-wrap justify-center gap-4">
          {plans?.map((plan) => {
            const displayName = plan.name;
            const active = isTierActive(plan);
            // Edits Studio Pro already comes with this Profile's plan.
            const included =
              isAddOnPlan(plan) && studioProState(billingStatus) === 'included';
            // For another type of Profile: said instead of a button that the
            // server would refuse.
            const notForThisProfile =
              !active && !planFitsProfile(plan, profile?.accountType);
            // One plan at a time: with one held, no other can be bought.
            const anotherHeld =
              !!held && !active && !notForThisProfile && !isAddOnPlan(plan);
            return (
              <div
                key={plan.id}
                className={`w-72 max-w-full p-5 rounded-xl border transition-colors flex flex-col justify-between space-y-5 ${
                  active
                    ? 'border-brand-primary/40 bg-brand-primary/10'
                    : 'border-white/5 glass-panel hover:bg-white/5'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between mb-4">
                    {getTierIcon(plan.name)}
                    {active && (
                      <span className="px-2.5 py-0.5 rounded-lg bg-brand-primary/15 text-brand-primary-text text-xs font-medium">
                        {t('creator.plans.active')}
                      </span>
                    )}
                  </div>

                  <h4 className="text-lg font-bold text-white tracking-tight mb-1">
                    {displayName}
                  </h4>

                  <div className="flex items-baseline gap-1">
                    <span className="text-2xl font-semibold text-white tabular-nums tracking-tight">
                      {formatCents(
                        plan.priceCents ?? 0,
                        i18n.language,
                        plan.currency || 'EUR',
                      )}
                    </span>
                    <span className="text-xs text-white/60">
                      {plan.interval === 'month'
                        ? t('creator.plans.per_month')
                        : t('creator.plans.per_year')}
                    </span>
                  </div>
                  <p className="mt-1 mb-4 text-xs text-white/60">
                    {t('vat.included')}
                  </p>

                  <ul className="space-y-2 pt-3 border-t border-white/6">
                    {plan.features.map((feature: string) => (
                      <li
                        key={feature}
                        className="flex items-center gap-2 text-xs text-white/80"
                      >
                        <CheckCircle2
                          size={14}
                          className="text-brand-primary-text shrink-0"
                        />
                        <span>{planFeatureLabel(feature, t)}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Plans are bought on the web only: not in the apps. */}
                {included && (
                  <p className="text-sm text-white/80">
                    {t('pricingPage.add_on.included')}
                  </p>
                )}
                {/* A plan that includes Edits Studio Pro ends the add-on
                    held, with its unused part refunded: said before paying. */}
                {!active &&
                  !notForThisProfile &&
                  !anotherHeld &&
                  !isAddOnPlan(plan) &&
                  studioProState(billingStatus) === 'held' &&
                  plan.features.includes('studio_pro') && (
                    <p
                      className="text-xs leading-relaxed text-white/60"
                      data-testid={`plan-${plan.id}-add-on-ends`}
                    >
                      {t('pricingPage.add_on.ends_with_plan')}
                    </p>
                  )}
                {notForThisProfile && (
                  <p className="text-sm leading-relaxed text-white/60">
                    {t(`pricingPage.for_profile.${plan.forAccountType}`)}
                  </p>
                )}
                {!active &&
                  !included &&
                  !notForThisProfile &&
                  !sellsInApp() && (
                    <p className="text-sm text-white/60">
                      {t('pricingPage.not_in_app')}
                    </p>
                  )}
                {anotherHeld &&
                  sellsInApp() &&
                  (changeableTo.includes(plan) ? (
                    <Button
                      variant="secondary"
                      onClick={() => change.ask(plan)}
                      className="button-alone"
                    >
                      {t('payments.plan_change.open', { name: plan.name })}
                    </Button>
                  ) : (
                    <OtherPlanHeld held={held} />
                  ))}
                {!active &&
                  !included &&
                  !notForThisProfile &&
                  !anotherHeld &&
                  sellsInApp() && (
                    <Button
                      variant="secondary"
                      disabled={checkoutMutation.isPending}
                      isLoading={checkoutMutation.isPending}
                      onClick={() =>
                        consent.ask((given) =>
                          checkoutMutation.mutate({ planId: plan.id, given }),
                        )
                      }
                      className="button-alone"
                    >
                      {t('creator.plans.upgrade_now')}
                    </Button>
                  )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
