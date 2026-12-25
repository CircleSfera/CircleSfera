import type { AdsAccess } from '@circlesfera/shared';
import { Megaphone, Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useCampaignList } from '../../../hooks/useCampaigns';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { formatCents } from '../../../utils/money';
import { sellsInApp } from '../../../utils/sellsInApp';
import { ErrorState } from '../../ErrorEmptyStates';
import { Button } from '../../ui';
import CreatorEmpty from '../CreatorEmpty';
import { CreatorRow } from '../CreatorPieces';
import CampaignForm from './CampaignForm';
import { RowsLoading } from './CampaignPieces';
import CampaignState from './CampaignState';

interface Props {
  access: AdsAccess | undefined;
  onOpen: (id: string) => void;
}

// The campaigns of the Profile, newest first, and the way to write another.
export default function CampaignList({ access, onOpen }: Props) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [writing, setWriting] = useState(false);
  const {
    campaigns,
    error,
    isLoading,
    refetch,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useCampaignList();
  const failed = !!error && campaigns.length === 0;
  if (isLoading) return <RowsLoading />;
  const canWrite = !!access?.open && access.allowed && sellsInApp();
  // A withdrawal is told always, also where nothing can be bought.
  const refusal =
    access?.withdrawal || (access?.open && sellsInApp()) ? access.reason : null;

  return (
    <div className="space-y-4 pb-8">
      {refusal ? (
        <CreatorEmpty
          icon={Megaphone}
          title={t('creator.campaigns.about')}
          message={
            access?.withdrawal
              ? `${t('creator.campaigns.withdrawn', {
                  reason: t(`adAccess.reasons.${access.withdrawal.reason}`),
                })} ${access.withdrawal.explanation}`
              : t(`creator.campaigns.refusal.${refusal}`)
          }
          action={
            refusal === 'COMPANY_NOT_VERIFIED'
              ? {
                  label: t('creator.campaigns.verify_company'),
                  onClick: () => navigate('/accounts/company'),
                }
              : refusal === 'BUSINESS_PROFILE_REQUIRED'
                ? {
                    label: t('creator.campaigns.see_plans'),
                    onClick: () => navigate('/creator/plans'),
                  }
                : access?.withdrawal
                  ? {
                      label: t('creator.campaigns.appeal'),
                      onClick: () =>
                        navigate(
                          `/accounts/appeals?targetType=AD_ACCESS&targetId=${access.withdrawal?.id}`,
                        ),
                    }
                  : undefined
          }
        />
      ) : canWrite && !failed && campaigns.length === 0 ? (
        <CreatorEmpty
          icon={Megaphone}
          title={t('creator.campaigns.empty')}
          message={t('creator.campaigns.price')}
          action={{
            label: t('creator.campaigns.new'),
            onClick: () => setWriting(true),
          }}
        />
      ) : null}

      {failed ? (
        <ErrorState
          message={apiErrorMessage(error, t, 'creator.campaigns.list_failed')}
          onRetry={() => void refetch()}
        />
      ) : null}

      {canWrite && campaigns.length > 0 ? (
        <div className="flex justify-end">
          <Button onClick={() => setWriting(true)}>
            <Plus size={16} aria-hidden />
            {t('creator.campaigns.new')}
          </Button>
        </div>
      ) : null}

      {campaigns.length > 0 ? (
        <div className="space-y-2">
          {campaigns.map((campaign) => (
            <CreatorRow
              key={campaign.id}
              title={campaign.name}
              facts={[
                [
                  t(`admin.creatives.objectives.${campaign.objective}`),
                  t('creator.campaigns.creatives', {
                    count: campaign.adCount,
                  }),
                ].join(' · '),
                campaign.beingPaid
                  ? t('creator.campaigns.payment_open')
                  : t('creator.campaigns.plus_vat', {
                      amount: formatCents(campaign.costCents, i18n.language),
                    }),
              ]}
              state={<CampaignState campaign={campaign} />}
              onOpen={() => onOpen(campaign.id)}
              openLabel={t('creator.promotions.open_this', {
                name: campaign.name,
              })}
            />
          ))}
          {hasNextPage ? (
            <Button
              variant="ghost"
              className="button-alone"
              onClick={() => void fetchNextPage()}
              isLoading={isFetchingNextPage}
            >
              {t('creator.campaigns.more')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {writing ? (
        <CampaignForm
          onClose={() => setWriting(false)}
          onSaved={({ id }) => onOpen(id)}
        />
      ) : null}
    </div>
  );
}
