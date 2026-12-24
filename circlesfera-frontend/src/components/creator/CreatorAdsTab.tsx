import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { useCampaignsShown } from '../../hooks/useCampaigns';
import { CreatorViewChoice } from './CreatorPieces';
import CreatorPromotionsTab from './CreatorPromotionsTab';
import CampaignList from './campaigns/CampaignList';
import CampaignPage from './campaigns/CampaignPage';
import type { CreatorToastFn } from './creatorToast';

const VIEWS = ['promotions', 'campaigns'] as const;
type View = (typeof VIEWS)[number];

// What a Profile pays to be seen more: the promotions of its posts and, once
// the Ads Manager is open, the campaigns of its company. The address says
// which is on the screen, so going back works.
export default function CreatorAdsTab({
  onToast,
}: {
  onToast: CreatorToastFn;
}) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const { shown, failed, isLoading, access } = useCampaignsShown();
  const id = params.get('id');
  // Back from the page of the payment provider.
  const returned = params.get('campaign');
  const told = useRef(false);

  useEffect(() => {
    if (!returned || told.current) return;
    told.current = true;
    const paid = returned === 'paid';
    onToast(
      t(
        paid
          ? 'creator.campaigns.confirming_payment'
          : 'creator.campaigns.unpaid',
      ),
      'info',
    );
    setParams(id ? { view: 'campaigns', id } : { view: 'campaigns' }, {
      replace: true,
    });
  }, [returned, id, onToast, setParams, t]);

  const asked: View =
    returned || params.get('view') === 'campaigns' ? 'campaigns' : 'promotions';
  if (asked === 'campaigns' && isLoading) {
    return (
      <div className="space-y-2" aria-busy>
        {['a', 'b', 'c'].map((key) => (
          <div key={key} className="h-20 rounded-xl bg-white/5 animate-pulse" />
        ))}
      </div>
    );
  }
  // Asked for by their address, they say that they could not be loaded.
  const view = shown || failed ? asked : 'promotions';
  if (view === 'campaigns' && id) {
    return (
      <CampaignPage
        key={id}
        id={id}
        onBack={() => setParams({ view: 'campaigns' })}
      />
    );
  }

  return (
    <div className="space-y-4">
      {shown ? (
        <div className="space-y-2">
          <CreatorViewChoice
            label={t('creator.campaigns.choose_view')}
            items={VIEWS.map((value) => ({
              value,
              label: t(`creator.campaigns.view.${value}`),
            }))}
            value={view}
            onChange={(next) =>
              setParams(next === 'campaigns' ? { view: next } : {})
            }
          />
          <p className="text-xs text-white/60 leading-relaxed">
            {t(`creator.campaigns.view_hint.${view}`)}
          </p>
        </div>
      ) : null}
      {view === 'campaigns' ? (
        <CampaignList
          access={access}
          onOpen={(next) => setParams({ view: 'campaigns', id: next })}
        />
      ) : (
        <CreatorPromotionsTab onToast={onToast} />
      )}
    </div>
  );
}
