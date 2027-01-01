import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  CreditCard,
  LifeBuoy,
  Loader2,
  type LucideIcon,
  Receipt,
  Settings,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { EmptyState, ErrorState } from '../../components/ErrorEmptyStates';
import { LoadingSpinner } from '../../components/LoadingStates';
import {
  MarketingCTA,
  MarketingPage,
  MarketingPageHeader,
  SignupCTA,
} from '../../components/marketing';
import { SECTION_TITLE } from '../../components/marketing/titles';
import { OtherPlanHeld } from '../../components/payments/OtherPlanHeld';
import { usePlanChange } from '../../components/payments/PlanChange';
import {
  useWithdrawalConsent,
  type WithdrawalConsentGiven,
} from '../../components/payments/WithdrawalConsent';
import { ArticleLinks } from '../../components/support/ArticleLinks';
import { BUTTON_FIT } from '../../components/ui/buttonWidth';
import { IconTile } from '../../components/ui/IconTile';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { useRegistrationOpen } from '../../hooks/useRegistrationOpen';
import { helpCentreApi } from '../../services/helpCentre.service';
import { paymentsApi } from '../../services/payments.service';
import { usersApi } from '../../services/users.service';
import { useAuthStore } from '../../stores/authStore';
import type { PlatformPlanDto } from '../../types';
import { reportPaymentError } from '../../utils/identityVerification';
import { logger } from '../../utils/logger';
import { formatCents } from '../../utils/money';
import { planFeatureLabel } from '../../utils/planFeatures';
import {
  heldPlan,
  isAddOnPlan,
  planFitsProfile,
  planOfLevel,
  plansToChangeTo,
  studioProState,
} from '../../utils/plans';
import { queryKeys } from '../../utils/queryKeys';
import { sellsInApp } from '../../utils/sellsInApp';

// The articles of the help centre that answer what is asked before paying.
const PRICING_ARTICLES = [
  'is-circlesfera-free',
  'what-plans-unlock',
  'identity-verification',
];

// Each one is asked for by its address: the list of the help centre holds
// only its first articles, and these must not depend on being among them.
// Shows nothing when the help centre does not answer: the link to all the
// questions below it stays.
function PricingQuestions() {
  const { i18n } = useTranslation();
  const { data: questions = [] } = useQuery({
    queryKey: ['help', 'pricing-articles', i18n.language],
    queryFn: async () => {
      const found = await Promise.all(
        PRICING_ARTICLES.map((slug) =>
          helpCentreApi
            .article(slug, i18n.language)
            .then((res) => res.data)
            // One that is missing or unpublished leaves the others.
            .catch(() => null),
        ),
      );
      return found.flatMap((article) => (article ? [article] : []));
    },
    retry: false,
  });
  if (questions.length === 0) return null;
  return (
    <div className="mt-6 w-full lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:-mt-4">
      <ArticleLinks articles={questions} />
    </div>
  );
}

// Whether a plan has a yearly price on sale.
function sellsYearly(plan: PlatformPlanDto): boolean {
  return (plan.yearlyPriceCents ?? 0) > 0;
}

// The largest plan whose features this one has and adds to, and what it adds:
// a list that repeats what the plan before it says hides the difference.
function planBeyond(plan: PlatformPlanDto, plans: PlatformPlanDto[]) {
  const own = plan.features ?? [];
  const below = plans
    .filter((other) => {
      const has = other.features ?? [];
      return (
        has.length > 0 &&
        has.length < own.length &&
        has.every((feature) => own.includes(feature))
      );
    })
    .sort((a, b) => (b.features ?? []).length - (a.features ?? []).length)[0];
  const already = below?.features ?? [];
  return {
    below,
    features: own.filter((feature) => !already.includes(feature)),
  };
}

// How much less a year costs than twelve months, in whole percent.
function yearlySavingsPercent(monthlyCents: number, yearlyCents: number) {
  return monthlyCents > 0 && yearlyCents > 0
    ? Math.round((1 - yearlyCents / (monthlyCents * 12)) * 100)
    : 0;
}

// Where a plan held is managed: Settings → Subscription.
const MANAGE_PLAN_PATH = '/accounts/billing';

const ASSURANCES = ['secure', 'upfront', 'manage', 'support'] as const;
const ASSURANCE_ICONS: Record<(typeof ASSURANCES)[number], LucideIcon> = {
  secure: CreditCard,
  upfront: Receipt,
  manage: Settings,
  support: LifeBuoy,
};

export default function Pricing() {
  const { t, i18n } = useTranslation();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const currentUser = useAuthStore((state) => state.profile);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [loadingPlanId, setLoadingPlanId] = useState<string | null>(null);
  const [billingCycle, setBillingCycle] = useState<'MONTHLY' | 'YEARLY'>(
    'MONTHLY',
  );

  const planDescriptions: Record<string, string> = {
    Plus: t('pricingPage.desc_plus'),
    Creator: t('pricingPage.desc_creator'),
    Business: t('pricingPage.desc_business'),
  };

  useEffect(() => {
    if (!isAuthenticated || !currentUser || currentUser.identityVerifiedAt) {
      return;
    }
    usersApi
      .syncIdentitySession()
      .then((res) => {
        if (res?.status === 'verified') {
          queryClient.invalidateQueries({ queryKey: queryKeys.myProfile() });
          toast.success(t('pricingPage.identity_verified'));
        }
      })
      .catch((err) => logger.error('Failed to sync identity session:', err));
  }, [isAuthenticated, currentUser, queryClient, t]);

  const {
    data: plans,
    isLoading,
    isError,
    refetch,
  } = useQuery<PlatformPlanDto[]>({
    queryKey: queryKeys.platformPlans(),
    queryFn: paymentsApi.getPlans,
  });

  const { data: billingStatus } = useQuery({
    queryKey: queryKeys.billingStatus(),
    queryFn: paymentsApi.getBillingStatus,
    enabled: isAuthenticated,
    retry: false,
  });

  const held = heldPlan(billingStatus);
  // The plan of the subscription when there is one; otherwise the plan the
  // Profile's level stands for.
  const isPlanActive = (plan: PlatformPlanDto) => {
    // The add-on is held beside the plan, never as it.
    if (isAddOnPlan(plan)) {
      return studioProState(billingStatus) === 'held';
    }
    if (held) return held.planName.toLowerCase() === plan.name.toLowerCase();
    return planOfLevel(currentUser?.verificationLevel, plans)?.id === plan.id;
  };

  // One plan at a time: with one held, no other is bought; the one held is
  // changed for it, when the server would.
  const change = usePlanChange();
  const changeableTo = plansToChangeTo(
    billingStatus?.subscription,
    plans,
    currentUser?.accountType,
  );
  const isAnotherHeld = (plan: PlatformPlanDto) =>
    !!held && !isAddOnPlan(plan) && !isPlanActive(plan);

  const cannotBuy = (plan: PlatformPlanDto) =>
    isPlanActive(plan) || isAnotherHeld(plan);
  const cannotBuyRef = useRef(cannotBuy);
  cannotBuyRef.current = cannotBuy;

  // Before paying for a plan: the consent to start at once and the
  // acknowledgement of losing the withdrawal right.
  const consent = useWithdrawalConsent('plan');
  const checkoutMutation = useMutation({
    mutationFn: async ({
      plan,
      given,
    }: {
      plan: PlatformPlanDto;
      given: WithdrawalConsentGiven;
    }) => {
      // A new plan is a purchase and comes with the consent.
      return paymentsApi.createSubscriptionCheckout(
        plan.id,
        // The add-on is bought by the year when it has a yearly price, and
        // by the month otherwise whatever the cycle shown.
        isAddOnPlan(plan) && !sellsYearly(plan) ? 'MONTHLY' : billingCycle,
        given,
      );
    },
    onSuccess: (res) => {
      if (res?.url) {
        window.location.href = res.url;
      }
    },
    onError: (error: unknown) =>
      reportPaymentError(error, t, 'pricingPage.checkout_error'),
    onSettled: () => setLoadingPlanId(null),
  });

  const handleTierClick = async (plan: PlatformPlanDto) => {
    if (!isAuthenticated) {
      navigate('/accounts/signup');
      return;
    }
    // A plan (or the add-on) already held is managed in the app, in
    // Settings → Subscription: cancelled or withdrawn from there, never in
    // the payment provider's portal, which keeps only the card, the billing
    // details and the invoices.
    if (isPlanActive(plan)) {
      navigate(MANAGE_PLAN_PATH);
      return;
    }
    consent.ask((given) => {
      // The billing status may have arrived while the dialog was open: a
      // plan held by then is managed, not bought a second time.
      if (cannotBuyRef.current(plan)) {
        navigate(MANAGE_PLAN_PATH);
        return;
      }
      setLoadingPlanId(plan.id);
      checkoutMutation.mutate({ plan, given });
    });
  };

  // An add-on on sale is shown apart, under the plans.
  const tierPlans = plans?.filter((plan) => !isAddOnPlan(plan));
  // The plan recommended is the one made for this type of profile; for a
  // personal one and for a visitor, the first that any profile can have.
  const recommended =
    (isAuthenticated &&
      tierPlans?.find(
        (plan) =>
          !!plan.forAccountType &&
          plan.forAccountType === currentUser?.accountType,
      )) ||
    tierPlans?.find((plan) => !plan.forAccountType);
  const addOn = plans?.find((plan) => isAddOnPlan(plan));
  const addOnState = studioProState(billingStatus);
  // The add-on follows the cycle chosen when it has a yearly price; without
  // one it is shown, and sold, by the month.
  const addOnYearly =
    billingCycle === 'YEARLY' && !!addOn && sellsYearly(addOn);
  const addOnSavingsPercent =
    addOnYearly && addOn
      ? yearlySavingsPercent(addOn.priceCents ?? 0, addOn.yearlyPriceCents ?? 0)
      : 0;

  // While no account can be created a visitor has nothing to choose yet: one
  // way to the Waitlist stands for the button of every plan.
  const waiting = useRegistrationOpen() === false && !isAuthenticated;

  const hasYearlyPlans = plans?.some(sellsYearly) ?? false;

  return (
    <MarketingPage withFooter={!isAuthenticated}>
      {consent.dialog}
      {change.dialog}
      <div className="mx-auto w-full max-w-6xl px-6 pb-14 sm:px-6 sm:pb-20">
        <MarketingPageHeader
          className="pt-12 pb-8 sm:pt-20 sm:pb-10"
          title={t('pricingPage.heading')}
          description={t('pricingPage.subtitle')}
        />

        {hasYearlyPlans && !isLoading && !isError && (
          <div className="mb-10 flex justify-center">
            <SegmentedControl
              id="billingCyclePill"
              label={t('pricingPage.billing_cycle_label')}
              value={billingCycle}
              onChange={setBillingCycle}
              items={[
                { value: 'MONTHLY', label: t('pricingPage.billing_monthly') },
                { value: 'YEARLY', label: t('pricingPage.billing_yearly') },
              ]}
            />
          </div>
        )}

        {isLoading ? (
          <div className="flex justify-center py-12">
            <LoadingSpinner size="lg" />
          </div>
        ) : isError ? (
          <ErrorState
            title={t('pricingPage.load_error_title')}
            message={t('pricingPage.load_error_message')}
            onRetry={() => refetch()}
          />
        ) : !tierPlans?.length ? (
          <EmptyState
            title={t('pricingPage.badge')}
            message={t('pricingPage.subtitle')}
          />
        ) : (
          // As many side by side as there is room for, the last row centred.
          <div className="flex flex-wrap justify-center gap-5">
            {tierPlans.map((plan) => {
              const isRecommended = plan.id === recommended?.id;
              const isActive = isPlanActive(plan);
              const monthlyCents = plan.priceCents ?? 0;
              const yearlyCents = plan.yearlyPriceCents ?? 0;
              const showYearly = billingCycle === 'YEARLY' && yearlyCents > 0;
              const displayCents = showYearly ? yearlyCents : monthlyCents;
              // The plan stores its interval in English ("month"): the two
              // known ones are said in the reader's language, any other is
              // shown as stored, never as a month.
              const intervalLabel =
                showYearly || plan.interval === 'year'
                  ? t('pricingPage.per_year')
                  : !plan.interval || plan.interval === 'month'
                    ? t('pricingPage.per_month')
                    : plan.interval;
              const savingsPercent = showYearly
                ? yearlySavingsPercent(monthlyCents, yearlyCents)
                : 0;
              // The plan's own description is stored in one language; a
              // known plan uses the text of the catalog.
              const description =
                planDescriptions[plan.name] ||
                plan.description ||
                t('pricingPage.default_description');
              // A plan belongs to one profile, and each plan is for one type
              // of profile. A visitor sees every plan as available.
              const notForThisProfile =
                isAuthenticated &&
                !isActive &&
                !planFitsProfile(plan, currentUser?.accountType);
              const anotherHeld = !notForThisProfile && isAnotherHeld(plan);
              // A plan that includes Edits Studio Pro, chosen while the
              // add-on is held: the add-on then ends and its unused part is
              // refunded. Said before paying.
              const endsAddOn =
                !isActive &&
                !notForThisProfile &&
                !anotherHeld &&
                addOnState === 'held' &&
                (plan.features ?? []).includes('studio_pro');

              // What the plan below it already has is said in one line.
              const { below, features } = planBeyond(plan, tierPlans);

              return (
                <article
                  key={plan.id}
                  className={`relative flex w-76 max-w-full flex-col rounded-2xl border p-6 ${
                    isRecommended
                      ? 'border-brand-primary/60 bg-brand-primary/10 shadow-[0_0_48px_-12px_rgba(var(--brand-primary-rgb),0.6)]'
                      : 'glass-panel'
                  }`}
                >
                  {isRecommended && (
                    <span className="absolute -top-3 left-6 rounded-full bg-brand-primary px-3 py-1 text-xs font-bold text-white">
                      {t('pricingPage.recommended')}
                    </span>
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-xl font-bold tracking-tight text-white">
                      {plan.name}
                    </h2>
                    {isActive && (
                      <span className="rounded-full border border-brand-primary/30 bg-brand-primary/20 px-2.5 py-1 text-xs font-bold text-brand-primary-text">
                        {t('pricingPage.current_plan')}
                      </span>
                    )}
                  </div>
                  <p className="mt-2 text-sm leading-relaxed text-white/60">
                    {description}
                  </p>
                  <p className="mt-5 flex flex-wrap items-baseline gap-x-1.5 gap-y-2">
                    <span className="text-4xl font-bold tracking-tight text-white">
                      {formatCents(
                        displayCents,
                        i18n.language,
                        plan.currency || 'EUR',
                      )}
                    </span>
                    <span className="text-sm text-white/60">
                      /{intervalLabel}
                    </span>
                    {savingsPercent > 0 && (
                      <span className="rounded-full border border-emerald-500/25 bg-emerald-500/15 px-2.5 py-1 text-xs font-bold text-emerald-400">
                        {t('pricingPage.save_percent', {
                          percent: savingsPercent,
                        })}
                      </span>
                    )}
                  </p>
                  {/* The price is what is paid: the taxes of the buyer's
                      country, where there are any, are inside it. */}
                  <p className="mt-2 text-xs text-white/60">
                    {t('vat.included')}
                  </p>

                  <ul className="mt-6 grow space-y-3 border-t border-white/8 pt-6">
                    {below && (
                      <li className="text-sm font-semibold text-white">
                        {t('pricingPage.everything_in', { plan: below.name })}
                      </li>
                    )}
                    {features.map((feature) => (
                      <li key={feature} className="flex items-start gap-3">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-primary/20">
                          <Check className="h-3 w-3 text-brand-primary-text" />
                        </span>
                        <span className="text-sm text-white/80">
                          {planFeatureLabel(feature, t)}
                        </span>
                      </li>
                    ))}
                  </ul>

                  {/* Plans are bought on the web only: not in the apps. */}
                  {waiting ? null : !sellsInApp() ? (
                    <p className="mt-6 text-center text-sm text-white/60">
                      {t('pricingPage.not_in_app')}
                    </p>
                  ) : anotherHeld && changeableTo.includes(plan) ? (
                    <MarketingCTA
                      variant={isRecommended ? 'primary' : 'secondary'}
                      className={`mt-6 self-center ${BUTTON_FIT}`}
                      onClick={() => change.ask(plan)}
                    >
                      {t('payments.plan_change.open', { name: plan.name })}
                    </MarketingCTA>
                  ) : anotherHeld && held ? (
                    <OtherPlanHeld held={held} className="mt-6 text-center" />
                  ) : (
                    <MarketingCTA
                      variant={isRecommended ? 'primary' : 'secondary'}
                      className={`mt-6 self-center ${BUTTON_FIT}`}
                      disabled={
                        loadingPlanId !== null ||
                        notForThisProfile ||
                        (billingCycle === 'YEARLY' && yearlyCents <= 0)
                      }
                      onClick={() => handleTierClick(plan)}
                      aria-describedby={
                        notForThisProfile
                          ? `plan-${plan.id}-profile`
                          : endsAddOn
                            ? `plan-${plan.id}-add-on-ends`
                            : undefined
                      }
                    >
                      {loadingPlanId === plan.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : isActive ? (
                        t('pricingPage.manage_subscription')
                      ) : (
                        t('pricingPage.default_button', { plan: plan.name })
                      )}
                    </MarketingCTA>
                  )}
                  {notForThisProfile && (
                    <p
                      id={`plan-${plan.id}-profile`}
                      className="mt-3 text-center text-sm leading-relaxed text-white/60"
                    >
                      {t(`pricingPage.for_profile.${plan.forAccountType}`)}
                    </p>
                  )}
                  {endsAddOn && (
                    <p
                      id={`plan-${plan.id}-add-on-ends`}
                      className="mt-3 text-center text-sm leading-relaxed text-white/60"
                    >
                      {t('pricingPage.add_on.ends_with_plan')}
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        )}
        {!isLoading && !isError && !!tierPlans?.length && (
          <p
            className="mt-4 text-center text-xs leading-relaxed text-white/60"
            data-testid="pricing-final-price"
          >
            {t('vat.final_price')}
          </p>
        )}

        {waiting && !!tierPlans?.length && (
          <div className="mt-10 text-center">
            <p className="mb-4 text-base text-white/60">
              {t('pricingPage.waiting')}
            </p>
            <SignupCTA>{t('landing.nav.sign_up')}</SignupCTA>
          </div>
        )}

        {addOn && !isLoading && !isError && (
          <section
            className="mt-16 text-center sm:mt-24"
            aria-labelledby="pricing-add-on"
            data-testid="pricing-add-on"
          >
            <h2 id="pricing-add-on" className={SECTION_TITLE}>
              {t('pricingPage.add_on.heading')}
            </h2>
            <p className="mx-auto mt-3 max-w-md text-balance text-base leading-relaxed text-white/60">
              {t('pricingPage.add_on.subtitle')}
            </p>
            <article className="mx-auto mt-8 flex w-76 max-w-full flex-col gap-6 rounded-2xl glass-panel border p-6 text-left sm:w-96">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-xl font-bold tracking-tight text-white">
                    {addOn.name}
                  </h3>
                  {addOnState === 'held' && (
                    <span className="rounded-full border border-brand-primary/30 bg-brand-primary/20 px-2.5 py-1 text-xs font-bold text-brand-primary-text">
                      {t('pricingPage.current_plan')}
                    </span>
                  )}
                </div>
                <ul className="mt-4 space-y-3">
                  {(
                    [
                      'export_4k',
                      'export_60fps',
                      'curves',
                      'effects',
                      'transitions',
                      'free_stays',
                    ] as const
                  ).map((point) => (
                    <li key={point} className="flex items-start gap-3">
                      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-primary/20">
                        <Check className="h-3 w-3 text-brand-primary-text" />
                      </span>
                      <span className="text-sm text-white/80">
                        {t(`pricingPage.add_on.points.${point}`)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="flex shrink-0 flex-col items-start gap-3">
                <p className="flex flex-wrap items-baseline gap-x-1.5 gap-y-2">
                  <span className="text-4xl font-bold tracking-tight text-white">
                    {formatCents(
                      addOnYearly
                        ? (addOn.yearlyPriceCents ?? 0)
                        : (addOn.priceCents ?? 0),
                      i18n.language,
                      addOn.currency || 'EUR',
                    )}
                  </span>
                  <span className="text-sm text-white/60">
                    /
                    {addOnYearly
                      ? t('pricingPage.per_year')
                      : t('pricingPage.per_month')}
                  </span>
                  {addOnSavingsPercent > 0 && (
                    <span className="rounded-full border border-emerald-500/25 bg-emerald-500/15 px-2.5 py-1 text-xs font-bold text-emerald-400">
                      {t('pricingPage.save_percent', {
                        percent: addOnSavingsPercent,
                      })}
                    </span>
                  )}
                </p>
                <p className="text-xs text-white/60">{t('vat.included')}</p>
                {billingCycle === 'YEARLY' && !addOnYearly && (
                  <p
                    className="text-xs text-white/60"
                    data-testid="pricing-add-on-monthly-only"
                  >
                    {t('pricingPage.add_on.monthly_only')}
                  </p>
                )}
                {addOnState === 'included' ? (
                  <p
                    className="text-sm text-white/80"
                    data-testid="pricing-add-on-included"
                  >
                    {t('pricingPage.add_on.included')}
                  </p>
                ) : waiting ? null : !sellsInApp() ? (
                  <p className="text-sm text-white/60">
                    {t('pricingPage.not_in_app')}
                  </p>
                ) : (
                  <MarketingCTA
                    variant="secondary"
                    disabled={loadingPlanId !== null}
                    onClick={() => handleTierClick(addOn)}
                  >
                    {loadingPlanId === addOn.id ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : addOnState === 'held' ? (
                      t('pricingPage.manage_subscription')
                    ) : (
                      t('pricingPage.add_on.button')
                    )}
                  </MarketingCTA>
                )}
              </div>
            </article>
          </section>
        )}

        {/* What holds for every plan */}
        <dl className="mx-auto mt-16 grid max-w-5xl gap-10 text-center sm:mt-24 md:grid-cols-2 lg:grid-cols-4 lg:gap-x-8">
          {ASSURANCES.map((key) => (
            <div key={key}>
              <dt className="flex flex-col items-center gap-3 text-lg font-bold tracking-tight text-white">
                <IconTile icon={ASSURANCE_ICONS[key]} size="sm" />
                {t(`pricingPage.assurances.${key}_title`)}
              </dt>
              <dd className="mt-1 text-balance text-base leading-relaxed text-white/60">
                {t(`pricingPage.assurances.${key}_desc`)}
              </dd>
            </div>
          ))}
        </dl>

        <section className="mx-auto mt-16 grid max-w-lg justify-items-center sm:mt-24 lg:max-w-none lg:grid-cols-[20rem_32rem] lg:grid-rows-[auto_1fr] lg:justify-center lg:justify-items-start lg:gap-x-24">
          <h2 className={`text-center lg:text-left ${SECTION_TITLE}`}>
            {t('landing.faq.title')}
          </h2>
          <PricingQuestions />
          <div className="mt-6">
            <MarketingCTA to="/help" variant="secondary">
              {t('pricingPage.all_questions')}
            </MarketingCTA>
          </div>
        </section>
      </div>
    </MarketingPage>
  );
}
