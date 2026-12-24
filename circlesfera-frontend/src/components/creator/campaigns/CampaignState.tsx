import type { AdCampaignSummary } from '@circlesfera/shared';
import { useTranslation } from 'react-i18next';
import { CreatorBadge } from '../CreatorPieces';

// Where a campaign stands, in a word or two. One the bank disputes is not
// shown, whatever else is true of it.
export default function CampaignState({
  campaign,
}: {
  campaign: Pick<AdCampaignSummary, 'status' | 'disputed'>;
}) {
  const { t } = useTranslation();
  const stopped = campaign.disputed && campaign.status === 'ACTIVE';
  return (
    <CreatorBadge on={campaign.status === 'ACTIVE' && !stopped}>
      {t(
        stopped
          ? 'creator.campaigns.stopped'
          : `creator.campaigns.state.${campaign.status}`,
      )}
    </CreatorBadge>
  );
}
