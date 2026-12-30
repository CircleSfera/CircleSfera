import {
  AD_BILLING_CITY_MAX_LENGTH,
  AD_BILLING_LINE_MAX_LENGTH,
  AD_BILLING_POSTAL_CODE_MAX_LENGTH,
  AD_TERMS_VERSION,
  type AdCampaignView,
  type AdCheckout,
  type PayAdCampaignInput,
} from '@circlesfera/shared';
import { type ReactNode, useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useCampaignChange } from '../../../hooks/useCampaigns';
import { campaignsApi } from '../../../services/campaigns.service';
import { isIdentityVerificationRequired } from '../../../utils/apiErrorMessage';
import { formatCents } from '../../../utils/money';
import { Dialog, Input } from '../../ui';
import { Field, FormActions, Hint } from './CampaignPieces';

/** Where the terms accepted with each payment are read. */
export const AD_TERMS_PATH = '/advertising-terms';

interface Props {
  title: string;
  // What it costs before VAT; null while it cannot be worked out.
  costCents: number | null;
  // What is asked before the address, such as the new budgets.
  children?: ReactNode;
  onPay: (input: PayAdCampaignInput) => Promise<AdCheckout>;
  onClose: () => void;
}

// The company's address, the terms, and on to the page of the payment
// provider, where the VAT and the total are read before paying.
export function PaymentForm({
  title,
  costCents,
  children,
  onPay,
  onClose,
}: Props) {
  const { t, i18n } = useTranslation();
  const [address, setAddress] = useState({
    line1: '',
    line2: '',
    postalCode: '',
    city: '',
    state: '',
  });
  const [accepted, setAccepted] = useState(false);
  const pay = useCampaignChange(onPay, ({ url }) => {
    window.location.assign(url);
  });

  const box = (
    part: keyof typeof address,
    maxLength: number,
    autoComplete: string,
  ) => (
    <Field label={t(`creator.campaigns.pay_form.${part}`)}>
      {({ id }) => (
        <Input
          id={id}
          value={address[part]}
          maxLength={maxLength}
          autoComplete={autoComplete}
          onChange={(e) => setAddress({ ...address, [part]: e.target.value })}
        />
      )}
    </Field>
  );

  return (
    <Dialog isOpen onClose={onClose} title={title} className="max-h-[90vh]">
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          const { line1, city, ...rest } = address;
          const given = Object.entries(rest)
            .map(([part, value]) => [part, value.trim()])
            .filter(([, value]) => value);
          pay.mutate(
            {
              termsVersion: AD_TERMS_VERSION,
              address: {
                line1: line1.trim(),
                city: city.trim(),
                ...Object.fromEntries(given),
              },
            },
            {
              // The notice offers the verification: its button cannot be
              // reached from behind this window.
              onError: (error) => {
                if (isIdentityVerificationRequired(error)) onClose();
              },
            },
          );
        }}
      >
        {children}
        <div className="space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-white">
              {t('creator.campaigns.pay_form.address')}
            </h3>
            <Hint>{t('creator.campaigns.pay_form.address_hint')}</Hint>
          </div>
          {box('line1', AD_BILLING_LINE_MAX_LENGTH, 'address-line1')}
          {box('line2', AD_BILLING_LINE_MAX_LENGTH, 'address-line2')}
          <div className="grid grid-cols-2 gap-3">
            {box(
              'postalCode',
              AD_BILLING_POSTAL_CODE_MAX_LENGTH,
              'postal-code',
            )}
            {box('city', AD_BILLING_CITY_MAX_LENGTH, 'address-level2')}
          </div>
          {box('state', AD_BILLING_CITY_MAX_LENGTH, 'address-level1')}
        </div>
        <div className="pt-4 border-t border-white/10 space-y-2">
          <p
            className="flex items-baseline justify-between gap-3"
            aria-live="polite"
          >
            <span className="text-sm text-white/80">
              {t('creator.campaigns.pay_form.total')}
            </span>
            <span className="text-lg font-semibold text-white tabular-nums">
              {costCents === null
                ? '—'
                : t('creator.campaigns.plus_vat', {
                    amount: formatCents(costCents, i18n.language),
                  })}
            </span>
          </p>
          <Hint>{t('creator.campaigns.pay_form.vat_hint')}</Hint>
        </div>
        <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2 text-sm text-white/80">
          <input
            type="checkbox"
            required
            checked={accepted}
            onChange={(e) => setAccepted(e.target.checked)}
            className="mt-0.5 h-5 w-5 shrink-0 accent-brand-primary"
          />
          <span>
            <Trans
              i18nKey="creator.campaigns.pay_form.terms"
              components={{
                terms: (
                  <Link
                    to={AD_TERMS_PATH}
                    target="_blank"
                    className="text-brand-primary-text underline hover:text-white"
                  />
                ),
              }}
            />
          </span>
        </label>
        <FormActions
          onCancel={onClose}
          label={t('creator.campaigns.pay_form.continue')}
          ready={
            accepted &&
            costCents !== null &&
            address.line1.trim() !== '' &&
            address.city.trim() !== ''
          }
          isSaving={pay.isPending || pay.isSuccess}
        />
      </form>
    </Dialog>
  );
}

/** Pays a whole draft. */
export function PayCampaign({
  campaign,
  onClose,
}: {
  campaign: AdCampaignView;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <PaymentForm
      title={t('creator.campaigns.pay_form.title')}
      costCents={campaign.costCents}
      onPay={(input) => campaignsApi.pay(campaign.id, input)}
      onClose={onClose}
    />
  );
}
