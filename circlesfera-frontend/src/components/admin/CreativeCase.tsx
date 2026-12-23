import {
  AD_REJECTION_REASON_MAX_LENGTH,
  AD_REJECTION_REASON_MIN_LENGTH,
  AD_REJECTION_RULES,
  type AdRejectionRule,
  type AdReviewItem,
  type AdReviewStatus,
  type DecideAdInput,
} from '@circlesfera/shared';
import { CheckCircle, ExternalLink, XCircle } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { platformOrigin } from '../../utils/adminPanel';
import { countryName } from '../../utils/countries';
import { formatDate, formatDateTime } from '../../utils/format';
import { formatCents } from '../../utils/money';
import { Button } from '../ui';
import { Dialog } from '../ui/Dialog';
import { Select } from '../ui/Select';
import { Textarea } from '../ui/Textarea';
import { StatusBadge } from './AdminTable';
import { CaseLine, CaseText } from './CaseFacts';

// The colour of the shared state pill for each state of the review.
const PILL: Record<AdReviewStatus, string> = {
  PENDING: 'pending',
  APPROVED: 'resolved',
  REJECTED: 'dismissed',
};

// The campaigns whose ads may still be decided.
const OPEN_CAMPAIGNS = ['IN_REVIEW', 'ACTIVE', 'PAUSED'];

export function CreativeState({ status }: { status: AdReviewStatus }) {
  const { t } = useTranslation();
  return (
    <StatusBadge
      status={PILL[status]}
      label={t(`admin.creatives.state.${status}`)}
    />
  );
}

interface Props {
  ad: AdReviewItem;
  deciding: boolean;
  onDecide: (input: DecideAdInput) => void;
  // Given when its advertiser changed it since it was opened: this version
  // is no longer decided, and it shows the new one.
  onSeeChanges?: () => void;
}

// An ad with everything staff need to decide it: what people will see, where
// it leads, who pays and whom it is for.
export default function CreativeCase({
  ad,
  deciding,
  onDecide,
  onSeeChanges,
}: Props) {
  const { t, i18n } = useTranslation();
  const { language } = i18n;
  const checkId = useId();
  const [addressChecked, setAddressChecked] = useState(false);
  const [rejecting, setRejecting] = useState(false);

  const { status, rejectionRule, rejectionReason } = ad.review;
  const waiting = status === 'PENDING';
  const open =
    !onSeeChanges &&
    status !== 'REJECTED' &&
    OPEN_CAMPAIGNS.includes(ad.campaign.status);
  const list = (names: string[]) =>
    new Intl.ListFormat(language, { type: 'conjunction' }).format(names);
  // Calendar days at midnight UTC: read in UTC so no time zone moves them.
  const day = (value: string) =>
    formatDate(value, language, { dateStyle: 'medium', timeZone: 'UTC' });

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-base font-bold text-white break-words">
            {ad.name}
          </h3>
          <p className="text-sm text-white/60 break-words">
            <a
              href={`${platformOrigin()}/${ad.advertiser.username}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center text-brand-primary-text"
            >
              @{ad.advertiser.username}
            </a>
            {ad.advertiser.companyName ? ` · ${ad.advertiser.companyName}` : ''}
          </p>
        </div>
        <span className="shrink-0">
          <CreativeState status={status} />
        </span>
      </div>

      {onSeeChanges && (
        <div
          role="alert"
          className="space-y-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100"
        >
          <p>{t('admin.creatives.changed')}</p>
          <Button
            variant="secondary"
            className="min-h-11"
            onClick={onSeeChanges}
          >
            {t('admin.creatives.see_changes')}
          </Button>
        </div>
      )}

      {waiting && ad.blockers.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100">
          <p className="font-semibold">{t('admin.creatives.blocked')}</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {ad.blockers.map((blocker) => (
              <li key={blocker}>{t(`admin.creatives.blockers.${blocker}`)}</li>
            ))}
          </ul>
        </div>
      )}

      {ad.post ? (
        <>
          <CreativeMedia media={ad.post.media} />
          <a
            href={`${platformOrigin()}/p/${ad.post.id}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-brand-primary-text"
          >
            <ExternalLink size={14} aria-hidden />
            {t('admin.creatives.open_post')}
          </a>
        </>
      ) : (
        <p className="text-sm text-white/60">{t('admin.creatives.no_post')}</p>
      )}

      <dl className="text-sm">
        {ad.post && (
          <CaseText label={t('admin.creatives.caption')}>
            {ad.post.caption || t('admin.creatives.no_caption')}
          </CaseText>
        )}
        {ad.destinationUrl && (
          <CaseText label={t('admin.creatives.destination')}>
            <a
              href={ad.destinationUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center break-all text-brand-primary-text underline underline-offset-2"
            >
              {ad.destinationUrl}
            </a>
          </CaseText>
        )}
        {rejectionRule && (
          <CaseText label={t('admin.creatives.rejected_for')}>
            {[t(`admin.ad_rules.${rejectionRule}`), rejectionReason]
              .filter(Boolean)
              .join(' · ')}
          </CaseText>
        )}
        <CaseLine label={t('admin.creatives.payer')}>
          {ad.payerName ?? ad.advertiser.companyName ?? '—'}
        </CaseLine>
        <CaseLine label={t('admin.creatives.political')}>
          {t(ad.political ? 'admin.creatives.yes' : 'admin.creatives.no')}
        </CaseLine>
        <CaseLine label={t('admin.creatives.campaign')}>
          {ad.campaign.name}
        </CaseLine>
        <CaseLine label={t('admin.creatives.objective')}>
          {t(`admin.creatives.objectives.${ad.campaign.objective}`)}
        </CaseLine>
        <CaseLine label={t('admin.creatives.days')}>
          {day(ad.adSet.startsOn)} – {day(ad.adSet.endsOn)}
        </CaseLine>
        <CaseLine label={t('admin.creatives.countries')}>
          {ad.adSet.countries.length > 0
            ? list(ad.adSet.countries.map((c) => countryName(c, language)))
            : t('admin.creatives.everywhere')}
        </CaseLine>
        <CaseLine label={t('admin.creatives.topics')}>
          {ad.adSet.topics.length > 0
            ? list(
                ad.adSet.topics.map((topic) =>
                  t(`adInterests.topics.${topic}`, { defaultValue: topic }),
                ),
              )
            : t('admin.creatives.any_topic')}
        </CaseLine>
        <CaseLine label={t('admin.creatives.placements')}>
          {list(
            ad.adSet.placements.map((place) =>
              t(`admin.creatives.places.${place}`),
            ),
          )}
        </CaseLine>
        {ad.payment && (
          <>
            <CaseLine label={t('admin.creatives.paid')}>
              {t('admin.creatives.paid_with_vat', {
                total: formatCents(ad.payment.totalCents, language),
                vat: formatCents(ad.payment.vatCents, language),
              })}
            </CaseLine>
            <CaseLine label={t('admin.creatives.address')}>
              {[
                ad.payment.postalCode,
                countryName(ad.payment.country, language),
              ]
                .filter(Boolean)
                .join(', ')}
            </CaseLine>
          </>
        )}
        <CaseLine label={t('admin.creatives.sent')}>
          {formatDateTime(ad.submittedAt, language)}
        </CaseLine>
      </dl>

      {waiting && open && ad.addressToCheck && (
        <label
          htmlFor={checkId}
          className="flex min-h-11 items-start gap-3 rounded-xl border border-white/10 bg-white/5 p-3 text-sm text-white/80"
        >
          <input
            id={checkId}
            type="checkbox"
            checked={addressChecked}
            onChange={(e) => setAddressChecked(e.target.checked)}
            className="mt-0.5 h-5 w-5 shrink-0 accent-brand-primary"
          />
          {t('admin.creatives.address_check')}
        </label>
      )}

      {open && (
        <div className="flex flex-col sm:flex-row flex-wrap gap-2">
          {waiting && (
            <Button
              variant="success"
              className="min-h-11"
              disabled={
                deciding ||
                ad.blockers.length > 0 ||
                (ad.addressToCheck && !addressChecked)
              }
              onClick={() =>
                onDecide({
                  decision: 'APPROVED',
                  submittedAt: ad.submittedAt,
                  ...(ad.addressToCheck && { addressChecked }),
                })
              }
            >
              <CheckCircle size={16} className="mr-2" aria-hidden />
              {t('admin.creatives.approve')}
            </Button>
          )}
          <Button
            variant="danger"
            className="min-h-11"
            disabled={deciding}
            onClick={() => setRejecting(true)}
          >
            <XCircle size={16} className="mr-2" aria-hidden />
            {t(
              waiting ? 'admin.creatives.reject' : 'admin.creatives.take_down',
            )}
          </Button>
        </div>
      )}

      <RejectDialog
        isOpen={rejecting && open}
        deciding={deciding}
        onClose={() => setRejecting(false)}
        onReject={(rule, reason) =>
          onDecide({
            decision: 'REJECTED',
            submittedAt: ad.submittedAt,
            rule,
            reason,
          })
        }
      />
    </div>
  );
}

// Everything the post shows, not only its first picture: what is approved is
// what people see. A video starts from the cover they see.
function CreativeMedia({
  media,
}: {
  media: NonNullable<AdReviewItem['post']>['media'];
}) {
  const { t } = useTranslation();
  return (
    <ul
      aria-label={t('admin.creatives.media')}
      className="flex snap-x gap-2 overflow-x-auto"
    >
      {media.map(({ id, url, type, thumbnailUrl }, index) => (
        <li
          key={id}
          className="relative h-[min(60vh,24rem)] shrink-0 snap-start overflow-hidden rounded-xl bg-black"
        >
          {type === 'video' ? (
            <video
              src={url}
              poster={thumbnailUrl ?? undefined}
              controls
              playsInline
              preload="metadata"
              aria-label={t('admin.creatives.media_item', { n: index + 1 })}
              className="h-full max-w-full object-contain"
            >
              <track kind="captions" />
            </video>
          ) : (
            <img
              src={url}
              alt={t('admin.creatives.media_item', { n: index + 1 })}
              className="h-full max-w-full object-contain"
            />
          )}
          {media.length > 1 && (
            <span className="absolute top-2 right-2 rounded-md bg-black/70 px-2 py-1 text-xs text-white">
              {index + 1}/{media.length}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

// The rule the ad breaks and the facts, both read by the advertiser.
function RejectDialog({
  isOpen,
  deciding,
  onClose,
  onReject,
}: {
  isOpen: boolean;
  deciding: boolean;
  onClose: () => void;
  onReject: (rule: AdRejectionRule, reason: string) => void;
}) {
  const { t } = useTranslation();
  // No rule is chosen beforehand, so none is sent by mistake.
  const [rule, setRule] = useState<AdRejectionRule | ''>('');
  const [reason, setReason] = useState('');
  const facts = reason.trim();

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={t('admin.creatives.reject_title')}
    >
      <div className="space-y-4">
        <p className="text-sm text-white/70">
          {t('admin.creatives.reject_hint')}
        </p>
        <Select
          label={t('admin.creatives.rule')}
          value={rule}
          onChange={(e) => setRule(e.target.value as AdRejectionRule | '')}
        >
          <option value="">{t('admin.creatives.rule_choose')}</option>
          {AD_REJECTION_RULES.map((key) => (
            <option key={key} value={key}>
              {t(`admin.ad_rules.${key}`)}
            </option>
          ))}
        </Select>
        <Textarea
          label={t('admin.creatives.reason')}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={t('admin.creatives.reason_placeholder')}
          maxLength={AD_REJECTION_REASON_MAX_LENGTH}
          rows={4}
        />
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" className="min-h-11" onClick={onClose}>
            {t('admin.shared.cancel')}
          </Button>
          <Button
            variant="danger"
            className="min-h-11"
            isLoading={deciding}
            disabled={!rule || facts.length < AD_REJECTION_REASON_MIN_LENGTH}
            onClick={() => rule && onReject(rule, facts)}
          >
            {t('admin.creatives.confirm_reject')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
