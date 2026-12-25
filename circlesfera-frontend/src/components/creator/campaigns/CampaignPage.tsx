import type { AdCampaignView, AdSetView, AdView } from '@circlesfera/shared';
import { ArrowLeft, Image as ImageIcon, Pencil, Plus } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  isDraft,
  isRunning,
  useCampaign,
  useCampaignChange,
} from '../../../hooks/useCampaigns';
import { campaignsApi } from '../../../services/campaigns.service';
import { apiErrorMessage } from '../../../utils/apiErrorMessage';
import { countryName } from '../../../utils/countries';
import { aimedLanguages, languageName } from '../../../utils/languages';
import { formatCents } from '../../../utils/money';
import { sellsInApp } from '../../../utils/sellsInApp';
import { formatUniversalDay } from '../../../utils/universalDay';
import { postThumbShape } from '../../common/MediaThumb';
import { ErrorState } from '../../ErrorEmptyStates';
import { Button, Card } from '../../ui';
import { BUTTON_GROUP } from '../../ui/buttonWidth';
import { CreatorBadge, CreatorRow, CreatorSection } from '../CreatorPieces';
import { creatorToast } from '../creatorToast';
import AdSetForm from './AdSetForm';
import CampaignFigures from './CampaignFigures';
import CampaignForm from './CampaignForm';
import CampaignPayments from './CampaignPayments';
import { ConfirmDialog, Hint, RowsLoading } from './CampaignPieces';
import CampaignState from './CampaignState';
import CreativeForm from './CreativeForm';
import { PayCampaign } from './PaymentForm';
import RaiseBudget, { raisable } from './RaiseBudget';

// What is open over the campaign: one thing at a time.
type Open =
  | { what: 'campaign' | 'pay' | 'raise' | 'end' }
  | { what: 'set'; adSet?: AdSetView }
  | { what: 'removeSet'; adSet: AdSetView }
  | { what: 'creative'; adSetId: string; ad?: AdView }
  | { what: 'removeCreative'; ad: AdView };

interface Props {
  id: string;
  onBack: () => void;
}

// A campaign with everything in it: written while it is a draft, followed
// once it is paid.
export default function CampaignPage({ id, onBack }: Props) {
  const { t } = useTranslation();
  const { data: campaign, error, isLoading, refetch } = useCampaign(id);

  return (
    <div className="mx-auto max-w-2xl space-y-6 pb-8">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex min-h-11 items-center gap-2 text-sm text-white/60 hover:text-white transition-colors"
      >
        <ArrowLeft size={16} aria-hidden />
        {t('creator.campaigns.all')}
      </button>
      {campaign ? (
        <Campaign campaign={campaign} onBack={onBack} />
      ) : isLoading ? (
        <RowsLoading />
      ) : (
        <ErrorState
          message={apiErrorMessage(error, t, 'creator.campaigns.load_failed')}
          onRetry={() => void refetch()}
        />
      )}
    </div>
  );
}

function Campaign({
  campaign,
  onBack,
}: {
  campaign: AdCampaignView;
  onBack: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState<Open | null>(null);
  const close = () => setOpen(null);
  const draft = isDraft(campaign);
  const running = isRunning(campaign);
  // What is being paid is what was written: it waits, or the payment is given
  // up first.
  const editable = campaign.beingPaid ? running : draft || running;
  const written = draft && !campaign.beingPaid;
  const onTheWeb = sellsInApp();
  // The bank gave a payment back, and disputes no other.
  const lost =
    campaign.payments.some(({ dispute }) => dispute === 'LOST') &&
    !campaign.payments.some(({ dispute }) => dispute === 'OPEN');

  const saved = () => {
    creatorToast(t('creator.campaigns.saved'));
    close();
  };
  const giveUp = useCampaignChange(() =>
    campaignsApi.giveUpPayment(campaign.id),
  );
  const end = useCampaignChange<void, unknown>(
    () =>
      draft
        ? campaignsApi.remove(campaign.id)
        : campaignsApi.cancel(campaign.id),
    () => {
      creatorToast(
        t(draft ? 'creator.campaigns.deleted' : 'creator.campaigns.cancelled'),
      );
      if (draft) onBack();
      else close();
    },
  );
  const removeSet = useCampaignChange(campaignsApi.removeSet, close);
  const removeCreative = useCampaignChange(campaignsApi.removeCreative, close);

  return (
    <>
      <header className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-2">
          <h2 className="text-lg font-semibold text-white tracking-tight wrap-break-word">
            {campaign.name}
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-white/60">
            <CampaignState campaign={campaign} />
            {t(`admin.creatives.objectives.${campaign.objective}`)}
          </div>
        </div>
        {written ? (
          <EditButton
            label={t('creator.campaigns.form.edit_title')}
            onClick={() => setOpen({ what: 'campaign' })}
          />
        ) : null}
      </header>

      {campaign.beingPaid ? (
        <Notice text={t('creator.campaigns.being_paid')}>
          <Button
            variant="secondary"
            onClick={() => giveUp.mutate(undefined)}
            isLoading={giveUp.isPending}
          >
            {t('creator.campaigns.give_up_payment')}
          </Button>
        </Notice>
      ) : null}
      {campaign.disputed ? (
        <Notice
          text={t(
            lost
              ? 'creator.campaigns.dispute_lost'
              : 'creator.campaigns.disputed',
          )}
        />
      ) : null}
      {campaign.status === 'IN_REVIEW' ? (
        <Notice text={t('creator.campaigns.in_review')} />
      ) : null}
      {campaign.status === 'REJECTED' ? (
        <Notice text={t('creator.campaigns.rejected')} />
      ) : null}

      {!draft || campaign.payments.some(({ status }) => status === 'PAID') ? (
        <CampaignFigures campaign={campaign} />
      ) : null}

      {campaign.adSets.map((adSet) => (
        <CreatorSection
          key={adSet.id}
          title={adSet.name}
          hint={adSetFacts(adSet)}
          action={
            editable ? (
              <EditButton
                label={t('creator.campaigns.set_form.edit_named', {
                  name: adSet.name,
                })}
                onClick={() => setOpen({ what: 'set', adSet })}
              />
            ) : null
          }
        >
          <div className="space-y-2">
            {adSet.ads.map((ad) => (
              <AdRow
                key={ad.id}
                ad={ad}
                onOpen={
                  editable
                    ? () => setOpen({ what: 'creative', adSetId: adSet.id, ad })
                    : undefined
                }
              />
            ))}
            {written ? (
              <Button
                variant="secondary"
                className="button-alone"
                onClick={() => setOpen({ what: 'creative', adSetId: adSet.id })}
              >
                <Plus size={16} aria-hidden />
                {t('creator.campaigns.add_creative')}
              </Button>
            ) : null}
          </div>
        </CreatorSection>
      ))}

      {written ? (
        <Button
          variant={campaign.adSetCount === 0 ? 'primary' : 'ghost'}
          className="button-alone"
          onClick={() => setOpen({ what: 'set' })}
        >
          <Plus size={16} aria-hidden />
          {t(
            campaign.adSetCount === 0
              ? 'creator.campaigns.add_set'
              : 'creator.campaigns.add_other_set',
          )}
        </Button>
      ) : null}

      <section className="space-y-4 border-t border-white/10 pt-5">
        <p className="flex items-baseline justify-between gap-3">
          <span className="text-sm text-white/80">
            {t('creator.campaigns.cost')}
          </span>
          <span className="text-xl font-semibold text-white tabular-nums">
            {t('creator.campaigns.plus_vat', {
              amount: formatCents(campaign.costCents, i18n.language),
            })}
          </span>
        </p>
        <Hint>{t('creator.campaigns.price')}</Hint>
        {written && campaign.problems.length > 0 ? (
          <div className="space-y-2">
            <p className="text-sm font-medium text-white">
              {t('creator.campaigns.missing')}
            </p>
            <ul className="list-disc space-y-1 pl-5 text-sm text-white/80">
              {campaign.problems.map((problem) => (
                <li key={problem}>
                  {t(`creator.campaigns.problems.${problem}`)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className={BUTTON_GROUP}>
          {written && onTheWeb ? (
            <Button
              disabled={campaign.problems.length > 0}
              onClick={() => setOpen({ what: 'pay' })}
            >
              {t('creator.campaigns.pay')}
            </Button>
          ) : null}
          {running &&
          onTheWeb &&
          !campaign.beingPaid &&
          !campaign.disputed &&
          raisable(campaign).length > 0 ? (
            <Button
              variant="secondary"
              onClick={() => setOpen({ what: 'raise' })}
            >
              {t('creator.campaigns.raise.open')}
            </Button>
          ) : null}
          {written || running ? (
            <Button variant="danger" onClick={() => setOpen({ what: 'end' })}>
              {t(draft ? 'creator.campaigns.delete' : 'creator.campaigns.stop')}
            </Button>
          ) : null}
        </div>
      </section>

      <CampaignPayments campaign={campaign} />

      {open?.what === 'campaign' ? (
        <CampaignForm campaign={campaign} onClose={close} onSaved={saved} />
      ) : null}
      {open?.what === 'set' ? (
        <AdSetForm
          campaign={campaign}
          adSet={open.adSet}
          onClose={close}
          // A new ad set goes on to its first ad.
          onSaved={(adSet) =>
            open.adSet
              ? saved()
              : setOpen({ what: 'creative', adSetId: adSet.id })
          }
          onRemove={
            open.adSet && written
              ? () =>
                  open.adSet &&
                  setOpen({ what: 'removeSet', adSet: open.adSet })
              : undefined
          }
        />
      ) : null}
      {open?.what === 'creative' ? (
        <CreativeForm
          campaign={campaign}
          adSetId={open.adSetId}
          ad={open.ad}
          onClose={close}
          onSaved={saved}
          onRemove={
            open.ad && written
              ? () =>
                  open.ad && setOpen({ what: 'removeCreative', ad: open.ad })
              : undefined
          }
        />
      ) : null}
      {open?.what === 'removeSet' ? (
        <ConfirmDialog
          title={t('creator.campaigns.set_form.remove')}
          message={t('creator.campaigns.set_form.remove_message', {
            name: open.adSet.name,
          })}
          confirmLabel={t('creator.campaigns.remove')}
          isBusy={removeSet.isPending}
          onConfirm={() => removeSet.mutate(open.adSet.id)}
          onClose={close}
        />
      ) : null}
      {open?.what === 'removeCreative' ? (
        <ConfirmDialog
          title={t('creator.campaigns.creative_form.remove')}
          message={t('creator.campaigns.creative_form.remove_message', {
            name: open.ad.name,
          })}
          confirmLabel={t('creator.campaigns.remove')}
          isBusy={removeCreative.isPending}
          onConfirm={() => removeCreative.mutate(open.ad.id)}
          onClose={close}
        />
      ) : null}
      {open?.what === 'end' ? (
        <ConfirmDialog
          title={t(
            draft ? 'creator.campaigns.delete' : 'creator.campaigns.stop',
          )}
          message={t(
            draft
              ? campaign.payments.some(({ status }) => status !== 'PENDING')
                ? 'creator.campaigns.delete_paid_message'
                : 'creator.campaigns.delete_message'
              : campaign.disputed
                ? 'creator.campaigns.stop_disputed_message'
                : 'creator.campaigns.stop_message',
          )}
          confirmLabel={t(
            draft ? 'creator.campaigns.remove' : 'creator.campaigns.stop_yes',
          )}
          isBusy={end.isPending}
          onConfirm={() => end.mutate()}
          onClose={close}
        />
      ) : null}
      {open?.what === 'pay' ? (
        <PayCampaign campaign={campaign} onClose={close} />
      ) : null}
      {open?.what === 'raise' ? (
        <RaiseBudget campaign={campaign} onClose={close} />
      ) : null}
    </>
  );

  // An ad set in words: how much, when, where and who it is aimed at.
  function adSetFacts(adSet: AdSetView): string {
    const language = i18n.language;
    return [
      t(`creator.campaigns.set_budget.${adSet.budgetType}`, {
        amount: formatCents(adSet.budgetCents, language),
      }),
      t('creator.campaigns.set_days', {
        from: formatUniversalDay(adSet.startsOn, language),
        to: formatUniversalDay(adSet.endsOn, language),
      }),
      adSet.placements
        .map((place) => t(`admin.creatives.places.${place}`))
        .join(', '),
      adSet.countries.length > 0
        ? adSet.countries.map((code) => countryName(code, language)).join(', ')
        : t('creator.promote.countries_everywhere'),
      ...aimedLanguages(adSet.languages).map((code) =>
        t('creator.promote.in_language', {
          language: languageName(code, language),
        }),
      ),
      ...(adSet.topics.length > 0
        ? [
            adSet.topics
              .map((topic) =>
                t(`adInterests.topics.${topic}`, { defaultValue: topic }),
              )
              .join(', '),
          ]
        : []),
    ].join(' · ');
  }
}

function EditButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <Button variant="ghost" size="icon" aria-label={label} onClick={onClick}>
      <Pencil size={18} aria-hidden />
    </Button>
  );
}

// Something to know about the campaign as a whole: as wide as its words.
function Notice({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <Card
      variant="glass"
      role="status"
      className="mx-auto w-fit max-w-full space-y-4 p-4 text-center text-sm text-white/80 leading-relaxed"
    >
      <p className="max-w-md">{text}</p>
      {children}
    </Card>
  );
}

// An ad: the post it shows, how its review stands and, when it was rejected,
// why and where to appeal.
function AdRow({ ad, onOpen }: { ad: AdView; onOpen?: () => void }) {
  const { t } = useTranslation();
  const { post, review } = ad;
  return (
    <div className="space-y-2">
      <CreatorRow
        mediaShape={postThumbShape(post?.type)}
        media={
          post?.thumbnailUrl ? (
            <img
              src={post.thumbnailUrl}
              alt=""
              className="h-full w-full object-cover"
            />
          ) : (
            <ImageIcon size={20} aria-hidden />
          )
        }
        title={ad.name}
        facts={[
          ad.destinationUrl ??
            post?.caption ??
            t(post ? 'creator.post.untitled' : 'admin.creatives.no_post'),
        ]}
        state={
          review ? (
            <CreatorBadge on={review.status === 'APPROVED'}>
              {t(`admin.creatives.state.${review.status}`)}
            </CreatorBadge>
          ) : undefined
        }
        onOpen={onOpen}
        openLabel={t('creator.campaigns.creative_form.edit_named', {
          name: ad.name,
        })}
      />
      {review?.status === 'REJECTED' ? (
        <p className="px-3 text-sm text-white/80 leading-relaxed">
          {[
            review.rejectionRule &&
              `${t(`admin.ad_rules.${review.rejectionRule}`)}.`,
            review.rejectionReason,
          ]
            .filter(Boolean)
            .join(' ')}{' '}
          <Link
            to={`/accounts/appeals?targetType=AD_REJECTION&targetId=${ad.id}`}
            className="text-brand-primary-text underline hover:text-white"
          >
            {t('creator.campaigns.appeal')}
          </Link>
        </p>
      ) : null}
    </div>
  );
}
