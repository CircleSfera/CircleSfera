import {
  AD_BUDGET_RAISE_MIN_CENTS,
  type AdCampaignView,
  type AdSetView,
} from '@circlesfera/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { campaignsApi } from '../../../services/campaigns.service';
import { formatCents, parseCents } from '../../../utils/money';
import { daysBetween, universalDay } from '../../../utils/universalDay';
import { Input } from '../../ui';
import { Field, Hint } from './CampaignPieces';
import { PaymentForm } from './PaymentForm';

/** The ad sets whose budget may still grow: those not over. */
export const raisable = (campaign: AdCampaignView) =>
  campaign.adSets.filter(({ endsOn }) => endsOn >= universalDay());

// What a larger budget costs: a daily one, for the days left, today included.
function raiseCents(adSet: AdSetView, toCents: number): number {
  const more = toCents - adSet.budgetCents;
  if (adSet.budgetType === 'TOTAL') return more;
  // The later of the two: a day written this way sorts as it falls.
  const [, from] = [adSet.startsOn, universalDay()].sort();
  return more * daysBetween(from, adSet.endsOn);
}

// The budget of a paid campaign made larger, with another payment. The figure
// is what the server will ask for; it works it out again by itself.
export default function RaiseBudget({
  campaign,
  onClose,
}: {
  campaign: AdCampaignView;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [typed, setTyped] = useState<Record<string, string>>({});

  const adSets = raisable(campaign);
  const wanted = adSets.flatMap((adSet) => {
    const text = typed[adSet.id]?.trim();
    return text ? [{ adSet, toCents: parseCents(text) }] : [];
  });
  const allLarger = wanted.every(
    ({ adSet, toCents }) => toCents !== null && toCents > adSet.budgetCents,
  );
  const costCents = wanted.reduce(
    (sum, { adSet, toCents }) => sum + raiseCents(adSet, toCents ?? 0),
    0,
  );
  const enough = allLarger && costCents >= AD_BUDGET_RAISE_MIN_CENTS;

  return (
    <PaymentForm
      title={t('creator.campaigns.raise.title')}
      costCents={enough ? costCents : null}
      onPay={(input) =>
        campaignsApi.raiseBudget(campaign.id, {
          ...input,
          adSets: wanted.map(({ adSet, toCents }) => ({
            id: adSet.id,
            budgetCents: toCents ?? 0,
          })),
        })
      }
      onClose={onClose}
    >
      <Hint>{t('creator.campaigns.raise.hint')}</Hint>
      {adSets.map((adSet) => (
        <Field
          key={adSet.id}
          label={adSet.name}
          hint={t(`creator.campaigns.raise.now.${adSet.budgetType}`, {
            amount: formatCents(adSet.budgetCents, i18n.language),
          })}
        >
          {({ id, describedBy }) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              inputMode="decimal"
              placeholder={t('creator.campaigns.raise.new_budget')}
              value={typed[adSet.id] ?? ''}
              onChange={(e) =>
                setTyped({ ...typed, [adSet.id]: e.target.value })
              }
              rightElement={
                <span className="text-sm text-white/60" aria-hidden>
                  €
                </span>
              }
            />
          )}
        </Field>
      ))}
    </PaymentForm>
  );
}
