import { Trans } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { HeldPlan } from '../../utils/plans';

/**
 * On a plan that cannot be bought because the Profile has another: which one,
 * and when this one can be chosen.
 */
export function OtherPlanHeld({
  held,
  className = '',
}: {
  held: HeldPlan;
  className?: string;
}) {
  return (
    <p className={`text-sm leading-relaxed text-white/60 ${className}`}>
      <Trans
        i18nKey={
          held.cancelAtPeriodEnd
            ? 'pricingPage.other_plan_ending'
            : 'pricingPage.other_plan'
        }
        values={{ plan: held.planName }}
        // A plan's name is text, and React escapes it already.
        tOptions={{ interpolation: { escapeValue: false } }}
        components={{
          settings: (
            <Link
              to="/accounts/billing"
              className="font-semibold text-brand-primary-text hover:underline"
            />
          ),
        }}
      />
    </p>
  );
}
