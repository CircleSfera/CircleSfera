import {
  AD_BUDGET_TYPES,
  AD_INTEREST_TOPICS,
  AD_LANGUAGES,
  AD_NAME_MAX_LENGTH,
  AD_PLACEMENTS,
  AD_SET_DAYS_MAX,
  AD_SET_START_DAYS_AHEAD_MAX,
  type AdCampaignView,
  type AdLanguage,
  type AdPlacement,
  type AdSetView,
  adViewsForBudget,
} from '@circlesfera/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isDraft, useCampaignChange } from '../../../hooks/useCampaigns';
import {
  type AdSetInput,
  campaignsApi,
} from '../../../services/campaigns.service';
import { toAppLocale } from '../../../utils/appLocale';
import { formatNumber } from '../../../utils/format';
import { formatCents, parseCents } from '../../../utils/money';
import {
  addDays,
  daysBetween,
  universalDay,
} from '../../../utils/universalDay';
import { Button, Dialog, Input } from '../../ui';
import ChipPicker from '../ChipPicker';
import CountryPicker from '../CountryPicker';
import { CreatorViewChoice } from '../CreatorPieces';
import LanguageChoice from '../LanguageChoice';
import { Choice, Field, FormActions, Hint } from './CampaignPieces';

interface Props {
  campaign: Pick<AdCampaignView, 'id' | 'status' | 'adSetCount'>;
  // The ad set to change; without one, a new one is made.
  adSet?: AdSetView;
  onClose: () => void;
  onSaved: (adSet: AdSetView) => void;
  onRemove?: () => void;
}

// Where, when and for how much. Once the campaign is paid, only its name and
// who it is aimed at change.
export default function AdSetForm({
  campaign,
  adSet,
  onClose,
  onSaved,
  onRemove,
}: Props) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const draft = isDraft(campaign);
  const [name, setName] = useState(
    adSet?.name ??
      t('creator.campaigns.set_form.default_name', {
        n: campaign.adSetCount + 1,
      }),
  );
  const [budgetType, setBudgetType] = useState(adSet?.budgetType ?? 'DAILY');
  const [amount, setAmount] = useState(
    adSet ? String(adSet.budgetCents / 100) : '10',
  );
  const [startsOn, setStartsOn] = useState(adSet?.startsOn ?? universalDay(1));
  const [endsOn, setEndsOn] = useState(adSet?.endsOn ?? universalDay(7));
  const [countries, setCountries] = useState(adSet?.countries ?? []);
  // One that names none is for all of them.
  const [languages, setLanguages] = useState<AdLanguage[]>(
    !adSet
      ? [toAppLocale(language)]
      : adSet.languages.length > 0
        ? adSet.languages
        : [...AD_LANGUAGES],
  );
  const [topics, setTopics] = useState(adSet?.topics ?? []);
  const [placements, setPlacements] = useState<AdPlacement[]>(
    adSet?.placements ?? [...AD_PLACEMENTS],
  );

  const save = useCampaignChange((input: AdSetInput) => {
    if (!adSet) return campaignsApi.createSet(campaign.id, input);
    const { name, countries, languages, topics, placements } = input;
    return campaignsApi.updateSet(
      adSet.id,
      draft ? input : { name, countries, languages, topics, placements },
    );
  }, onSaved);

  const budgetCents = parseCents(amount);
  const days = daysBetween(startsOn, endsOn);
  const costCents =
    budgetCents === null
      ? null
      : budgetType === 'DAILY'
        ? budgetCents * days
        : budgetCents;
  const ready =
    name.trim() !== '' && placements.length > 0 && !!costCents && days > 0;

  const toggle = (place: AdPlacement) =>
    setPlacements(
      AD_PLACEMENTS.filter((one) =>
        one === place ? !placements.includes(one) : placements.includes(one),
      ),
    );

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={t(
        adSet
          ? 'creator.campaigns.set_form.edit_title'
          : 'creator.campaigns.set_form.new_title',
      )}
      className="max-h-[90vh]"
    >
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({
            name: name.trim(),
            budgetType,
            budgetCents: budgetCents ?? 0,
            startsOn,
            endsOn,
            countries,
            languages,
            topics,
            placements,
          });
        }}
      >
        {draft ? null : (
          <p className="text-sm text-white/80 leading-relaxed">
            {t('creator.campaigns.reviewed_again')}
          </p>
        )}
        <Field label={t('creator.campaigns.form.name')}>
          {({ id }) => (
            <Input
              id={id}
              value={name}
              maxLength={AD_NAME_MAX_LENGTH}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>

        {draft ? (
          <>
            <Choice label={t('creator.campaigns.set_form.budget')}>
              <CreatorViewChoice
                wrap
                label={t('creator.campaigns.set_form.budget')}
                items={AD_BUDGET_TYPES.map((value) => ({
                  value,
                  label: t(`creator.campaigns.set_form.type.${value}`),
                }))}
                value={budgetType}
                onChange={setBudgetType}
              />
            </Choice>
            <Field
              label={t(`creator.campaigns.set_form.amount.${budgetType}`)}
              hint={t('creator.campaigns.set_form.amount_hint')}
            >
              {({ id, describedBy }) => (
                <Input
                  id={id}
                  aria-describedby={describedBy}
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  rightElement={
                    <span className="text-sm text-white/60" aria-hidden>
                      €
                    </span>
                  }
                />
              )}
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('creator.campaigns.set_form.starts')}>
                {({ id }) => (
                  <Input
                    id={id}
                    type="date"
                    value={startsOn}
                    // The one a draft was saved with may have passed: the
                    // rest of it can still be changed.
                    min={
                      startsOn === adSet?.startsOn ? undefined : universalDay()
                    }
                    max={universalDay(AD_SET_START_DAYS_AHEAD_MAX)}
                    onChange={(e) => setStartsOn(e.target.value)}
                  />
                )}
              </Field>
              <Field label={t('creator.campaigns.set_form.ends')}>
                {({ id }) => (
                  <Input
                    id={id}
                    type="date"
                    value={endsOn}
                    min={startsOn}
                    max={startsOn ? addDays(startsOn, AD_SET_DAYS_MAX - 1) : ''}
                    onChange={(e) => setEndsOn(e.target.value)}
                  />
                )}
              </Field>
            </div>
            <Hint>{t('creator.campaigns.set_form.days_hint')}</Hint>
          </>
        ) : null}

        <Choice label={t('admin.creatives.placements')}>
          <div className="flex flex-wrap gap-2">
            {AD_PLACEMENTS.map((place) => (
              <button
                key={place}
                type="button"
                aria-pressed={placements.includes(place)}
                onClick={() => toggle(place)}
                className={`min-h-11 px-4 rounded-full border text-sm font-medium transition-colors ${
                  placements.includes(place)
                    ? 'bg-brand-primary/20 border-brand-primary/40 text-white'
                    : 'bg-white/3 border-white/10 text-white/60 hover:text-white hover:bg-white/5'
                }`}
              >
                {t(`admin.creatives.places.${place}`)}
              </button>
            ))}
          </div>
        </Choice>
        <Field
          label={t('creator.promote.countries')}
          hint={t('creator.promote.countries_hint')}
        >
          {({ id, describedBy }) => (
            <CountryPicker
              id={id}
              describedBy={describedBy}
              value={countries}
              onChange={setCountries}
            />
          )}
        </Field>
        <Choice label={t('creator.promote.language')}>
          <LanguageChoice value={languages} onChange={setLanguages} />
          <Hint>{t('creator.promote.language_hint')}</Hint>
        </Choice>
        <Field
          label={t('creator.campaigns.set_form.topics')}
          hint={t('creator.campaigns.set_form.topics_hint')}
        >
          {({ id, describedBy }) => (
            <ChipPicker
              id={id}
              describedBy={describedBy}
              value={topics}
              onChange={setTopics}
              options={AD_INTEREST_TOPICS.map((code) => ({
                code,
                name: t(`adInterests.topics.${code}`),
              }))}
              addLabel={t('creator.campaigns.set_form.topics_add')}
              removeLabel={(topic) =>
                t('creator.promote.countries_remove', { name: topic })
              }
              noneLabel={t('creator.campaigns.set_form.topics_any')}
            />
          )}
        </Field>

        {draft && costCents ? (
          <div
            className="pt-4 border-t border-white/10 space-y-1"
            aria-live="polite"
          >
            <p className="flex items-baseline justify-between gap-3">
              <span className="text-sm text-white/80">
                {t('creator.campaigns.set_form.cost', { count: days })}
              </span>
              <span className="text-lg font-semibold text-white tabular-nums">
                {t('creator.campaigns.plus_vat', {
                  amount: formatCents(costCents, language),
                })}
              </span>
            </p>
            <Hint>
              {t('creator.campaigns.set_form.views', {
                views: formatNumber(adViewsForBudget(costCents), language),
              })}
            </Hint>
          </div>
        ) : null}

        <FormActions
          onCancel={onClose}
          label={t(adSet ? 'creator.campaigns.save' : 'creator.campaigns.next')}
          ready={ready}
          isSaving={save.isPending}
        />
        {onRemove ? (
          <Button
            type="button"
            variant="ghost"
            className="button-alone"
            onClick={onRemove}
          >
            {t('creator.campaigns.set_form.remove')}
          </Button>
        ) : null}
      </form>
    </Dialog>
  );
}
