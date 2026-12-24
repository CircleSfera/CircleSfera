import type { AdCampaignView, AdPaymentView } from '@circlesfera/shared';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { campaignsApi } from '../../../services/campaigns.service';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { formatDate } from '../../../utils/format';
import { formatCents } from '../../../utils/money';
import { Button, Card } from '../../ui';
import { BUTTON_GROUP } from '../../ui/buttonWidth';
import { CreatorSection } from '../CreatorPieces';
import { creatorToast } from '../creatorToast';

// The payments of a campaign, each with its invoice and what was given back.
export default function CampaignPayments({
  campaign,
}: {
  campaign: AdCampaignView;
}) {
  const { t } = useTranslation();
  // One still open is told at the top of the campaign.
  const made = campaign.payments.filter(({ status }) => status !== 'PENDING');
  if (made.length === 0) return null;
  return (
    <CreatorSection title={t('creator.campaigns.payments.title')}>
      <div className="space-y-2">
        {made.map((payment) => (
          <Payment
            key={payment.id}
            campaignId={campaign.id}
            payment={payment}
          />
        ))}
      </div>
    </CreatorSection>
  );
}

function Payment({
  campaignId,
  payment,
}: {
  campaignId: string;
  payment: AdPaymentView;
}) {
  const { t, i18n } = useTranslation();
  const money = (cents: number) => formatCents(cents, i18n.language);
  const { refund } = payment;
  // The provider makes the address when it is asked for, and it does not last.
  const open = useMutation({
    mutationFn: (paper: 'invoice' | 'creditNote') =>
      campaignsApi[paper](campaignId, payment.id),
    onSuccess: ({ url }) => window.location.assign(url),
    onError: (error) =>
      creatorToast(
        apiErrorMessage(error, t, 'creator.campaigns.payments.paper_failed'),
        'error',
      ),
  });

  return (
    <Card variant="glass" className="p-4 space-y-3">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-sm font-medium text-white">
          {t(
            payment.raises.length > 0
              ? 'creator.campaigns.payments.raise'
              : 'creator.campaigns.payments.whole',
          )}
        </p>
        <p className="text-base font-semibold text-white tabular-nums">
          {money(payment.totalCents ?? payment.budgetCents)}
        </p>
      </div>
      <p className="text-xs text-white/60 leading-relaxed">
        {[
          formatDate(payment.paidAt ?? payment.createdAt, i18n.language),
          payment.vatCents === null
            ? null
            : t('creator.campaigns.payments.vat', {
                amount: money(payment.vatCents),
              }),
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {payment.status === 'NOT_APPLIED' ? (
        <p className="text-sm text-white/80 leading-relaxed">
          {t('creator.campaigns.payments.not_applied')}
        </p>
      ) : null}
      {payment.dispute ? (
        <p className="text-sm text-white/80 leading-relaxed">
          {t(`creator.campaigns.payments.dispute.${payment.dispute}`)}
        </p>
      ) : null}
      {/* While the bank decides, what is due waits. */}
      {refund && (refund.status === 'MADE' || payment.dispute !== 'OPEN') ? (
        <p className="text-sm text-white/80 leading-relaxed">
          {t(`creator.campaigns.payments.refund.${refund.status}`, {
            amount: money(refund.totalCents ?? refund.budgetCents),
          })}
        </p>
      ) : null}
      <div className={BUTTON_GROUP}>
        <Button
          variant="secondary"
          onClick={() => open.mutate('invoice')}
          isLoading={open.isPending && open.variables === 'invoice'}
        >
          {t('creator.campaigns.payments.invoice')}
        </Button>
        {refund?.hasCreditNote ? (
          <Button
            variant="secondary"
            onClick={() => open.mutate('creditNote')}
            isLoading={open.isPending && open.variables === 'creditNote'}
          >
            {t('creator.campaigns.payments.credit_note')}
          </Button>
        ) : null}
      </div>
    </Card>
  );
}
