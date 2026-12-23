import {
  AD_NAME_MAX_LENGTH,
  AD_OBJECTIVES,
  type AdCampaignView,
  type AdObjective,
} from '@circlesfera/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCampaignChange } from '../../../hooks/useCampaigns';
import {
  type CampaignInput,
  campaignsApi,
} from '../../../services/campaigns.service';
import { Dialog, Input } from '../../ui';
import { CreatorViewChoice } from '../CreatorPieces';
import { Choice, Field, FormActions } from './CampaignPieces';

interface Props {
  // The draft to change; without one, a new campaign is made.
  campaign?: AdCampaignView;
  onClose: () => void;
  onSaved: (campaign: AdCampaignView) => void;
}

// What a campaign is called and what it is for: the first step.
export default function CampaignForm({ campaign, onClose, onSaved }: Props) {
  const { t } = useTranslation();
  const [name, setName] = useState(campaign?.name ?? '');
  const [objective, setObjective] = useState<AdObjective>(
    campaign?.objective ?? 'REACH',
  );
  const save = useCampaignChange(
    (input: CampaignInput) =>
      campaign
        ? campaignsApi.update(campaign.id, input)
        : campaignsApi.create(input),
    onSaved,
  );

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={t(
        campaign
          ? 'creator.campaigns.form.edit_title'
          : 'creator.campaigns.form.new_title',
      )}
    >
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ name: name.trim(), objective });
        }}
      >
        <Field
          label={t('creator.campaigns.form.name')}
          hint={t('creator.campaigns.form.name_hint')}
        >
          {({ id, describedBy }) => (
            <Input
              id={id}
              aria-describedby={describedBy}
              value={name}
              maxLength={AD_NAME_MAX_LENGTH}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Choice
          label={t('creator.campaigns.form.objective')}
          hint={t(`creator.campaigns.objective_hint.${objective}`)}
        >
          <CreatorViewChoice
            wrap
            label={t('creator.campaigns.form.objective')}
            items={AD_OBJECTIVES.map((value) => ({
              value,
              label: t(`admin.creatives.objectives.${value}`),
            }))}
            value={objective}
            onChange={setObjective}
          />
        </Choice>
        <FormActions
          onCancel={onClose}
          label={t(
            campaign ? 'creator.campaigns.save' : 'creator.campaigns.next',
          )}
          ready={name.trim() !== ''}
          isSaving={save.isPending}
        />
      </form>
    </Dialog>
  );
}
