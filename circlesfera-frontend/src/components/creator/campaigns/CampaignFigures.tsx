import type { AdCampaignView, AdFigures } from '@circlesfera/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCampaignFigures } from '../../../hooks/useCampaigns';
import { formatNumber } from '../../../utils/format';
import { formatCents } from '../../../utils/money';
import { formatUniversalDay } from '../../../utils/universalDay';
import { ErrorState } from '../../ErrorEmptyStates';
import { Button } from '../../ui';
import {
  CreatorFigure,
  CreatorFigures,
  CreatorRow,
  CreatorSection,
  CreatorViewChoice,
} from '../CreatorPieces';
import { Hint, RowsLoading } from './CampaignPieces';

const GROUPS = ['ads', 'places', 'days'] as const;
// The days shown before the rest is asked for.
const DAYS_FIRST = 7;

// Those that people see, or have seen.
const SHOWN = ['ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED'];

// What a paid campaign got for its money: its totals, and the same by ad, by
// place and by day.
export default function CampaignFigures({
  campaign,
}: {
  campaign: AdCampaignView;
}) {
  const { t, i18n } = useTranslation();
  const { data, isLoading, refetch } = useCampaignFigures(campaign.id);
  const [group, setGroup] = useState<(typeof GROUPS)[number]>('ads');
  const [allDays, setAllDays] = useState(false);

  const count = (value: number) => formatNumber(value, i18n.language) ?? '0';
  const money = (cents: number) => formatCents(cents, i18n.language);
  const few = t('creator.campaigns.figures.few');
  // The facts of a group in words, or that it is too small to tell.
  const facts = (figures: AdFigures | null, people?: number | null) =>
    figures
      ? [
          t('creator.campaigns.figures.views_of', {
            count: figures.views,
            formatted: count(figures.views),
          }),
          ...(people
            ? [
                t('creator.campaigns.figures.people_of', {
                  count: people,
                  formatted: count(people),
                }),
              ]
            : []),
          t('creator.campaigns.figures.clicks_of', {
            count: figures.clicks,
            formatted: count(figures.clicks),
          }),
          money(figures.spentCents),
        ]
      : [few];

  const nameOf = new Map(
    campaign.adSets.flatMap(({ ads }) => ads.map((ad) => [ad.id, ad.name])),
  );
  const rows = data && {
    ads: data.byAd.map(({ adId, people, figures }) => ({
      key: adId,
      title: nameOf.get(adId) ?? '',
      facts: facts(figures, people),
    })),
    places: data.byPlacement.map(({ placement, figures }) => ({
      key: placement,
      title: t(`admin.creatives.places.${placement}`),
      facts: facts(figures),
    })),
    days: data.byDay.map(({ day, figures }) => ({
      key: day,
      title: formatUniversalDay(day, i18n.language),
      facts: facts(figures),
    })),
  };
  const shown =
    group === 'days' && !allDays
      ? rows?.days.slice(0, DAYS_FIRST)
      : rows?.[group];

  // One that waits for review or was rejected may have run before: nothing is
  // said of it once it is known that it did not.
  const isUnseen = isLoading || data?.views === 0;
  if (!SHOWN.includes(campaign.status) && isUnseen) return null;

  return (
    <CreatorSection title={t('creator.campaigns.figures.title')}>
      {isLoading ? (
        <RowsLoading />
      ) : !data ? (
        <ErrorState
          message={t('creator.campaigns.figures.load_failed')}
          onRetry={() => void refetch()}
        />
      ) : data.views === 0 ? (
        <Hint>{t('creator.campaigns.figures.none')}</Hint>
      ) : (
        <div className="space-y-4">
          <CreatorFigures>
            <CreatorFigure
              label={t('creator.campaigns.figures.views')}
              value={count(data.views)}
            />
            <CreatorFigure
              label={t('creator.campaigns.figures.people')}
              value={data.people === null ? '–' : count(data.people)}
              hint={
                data.people !== null
                  ? undefined
                  : data.clicks === null
                    ? few
                    : t('creator.campaigns.figures.uncounted')
              }
            />
            <CreatorFigure
              label={t('creator.campaigns.figures.clicks')}
              value={data.clicks === null ? '–' : count(data.clicks)}
              hint={data.clicks === null ? few : undefined}
            />
            <CreatorFigure
              label={t('creator.campaigns.figures.spent')}
              value={money(data.spentCents)}
            />
          </CreatorFigures>
          <CreatorViewChoice
            wrap
            label={t('creator.campaigns.figures.group')}
            items={GROUPS.map((value) => ({
              value,
              label: t(`creator.campaigns.figures.by.${value}`),
            }))}
            value={group}
            onChange={setGroup}
          />
          <div className="space-y-2">
            {shown?.map(({ key, ...row }) => (
              <CreatorRow key={key} {...row} />
            ))}
          </div>
          {rows &&
          group === 'days' &&
          !allDays &&
          rows.days.length > DAYS_FIRST ? (
            <Button
              variant="ghost"
              className="button-alone"
              onClick={() => setAllDays(true)}
            >
              {t('creator.campaigns.figures.all_days')}
            </Button>
          ) : null}
          <Hint>{t('creator.campaigns.figures.about')}</Hint>
        </div>
      )}
    </CreatorSection>
  );
}
