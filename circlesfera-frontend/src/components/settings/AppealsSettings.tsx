import { APPEAL_REASON_MIN_LENGTH } from '@circlesfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle, Clock, MinusCircle, XCircle } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import {
  type Appeal,
  type AppealTargetType,
  createAppeal,
  getMyAppeals,
} from '../../services/appeals.service';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { formatDate } from '../../utils/format';
import { LoadingSpinner } from '../LoadingStates';
import { Button, Select, Textarea } from '../ui';
import ProfileStandingSection from './ProfileStandingSection';
import SettingsSection from './SettingsSection';

const FIELD_LABEL = 'block text-sm font-medium text-white mb-1.5';

const APPEAL_TYPES: AppealTargetType[] = [
  'POST_REMOVAL',
  'ACCOUNT_BAN',
  'BOT_LABEL',
  'STRIKE',
  'RESTRICTION',
  'PROMOTION_REJECTION',
  'AD_REJECTION',
  'AD_ACCESS',
];

// Decisions the server finds from the account alone; any other is one of
// several, and the appeal must say which.
const ABOUT_THE_ACCOUNT: ReadonlySet<AppealTargetType> = new Set([
  'ACCOUNT_BAN',
  'BOT_LABEL',
  'AD_ACCESS',
]);

function parseAppealTargetType(value: string | null): AppealTargetType | null {
  if (!value) return null;
  return APPEAL_TYPES.includes(value as AppealTargetType)
    ? (value as AppealTargetType)
    : null;
}

export default function AppealsSettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const [targetType, setTargetType] =
    useState<AppealTargetType>('POST_REMOVAL');
  const [targetId, setTargetId] = useState('');
  const [reason, setReason] = useState('');
  const [targetIdLocked, setTargetIdLocked] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const needsTarget = !ABOUT_THE_ACCOUNT.has(targetType);

  // Opens the form for a warning or strike listed in the profile standing.
  const appealStrike = (strikeId: string) => {
    setTargetType('STRIKE');
    setTargetId(strikeId);
    setTargetIdLocked(true);
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  useEffect(() => {
    const typeFromQuery = parseAppealTargetType(searchParams.get('targetType'));
    const idFromQuery = searchParams.get('targetId')?.trim() || '';
    if (!typeFromQuery && !idFromQuery) return;

    if (typeFromQuery) setTargetType(typeFromQuery);
    if (idFromQuery) {
      setTargetId(idFromQuery);
      setTargetIdLocked(true);
    }

    const next = new URLSearchParams(searchParams);
    next.delete('targetType');
    next.delete('targetId');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const { data: appeals, isLoading } = useQuery({
    queryKey: ['myAppeals'],
    queryFn: getMyAppeals,
  });

  const pendingAppealIds = useMemo(
    () =>
      new Set(
        (appeals ?? [])
          .filter((a) => a.status === 'PENDING' && a.targetId)
          .map((a) => a.targetId as string),
      ),
    [appeals],
  );

  const createMutation = useMutation({
    mutationFn: createAppeal,
    onSuccess: () => {
      toast.success(t('settings.appeals.created'));
      setTargetId('');
      setTargetIdLocked(false);
      setReason('');
      queryClient.invalidateQueries({ queryKey: ['myAppeals'] });
    },
    // A decision past its six months, or already appealed, says so.
    onError: (err) => {
      toast.error(apiErrorMessage(err, t, 'settings.appeals.error'));
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (needsTarget && !targetId.trim()) {
      toast.error(t('settings.appeals.target_id_missing'));
      return;
    }
    if (!reason.trim()) {
      toast.error(t('settings.appeals.reason_required'));
      return;
    }
    if (reason.trim().length < APPEAL_REASON_MIN_LENGTH) {
      toast.error(
        t('settings.appeals.reason_short', { min: APPEAL_REASON_MIN_LENGTH }),
      );
      return;
    }
    createMutation.mutate({
      targetType,
      targetId: targetId.trim() || undefined,
      reason: reason.trim(),
    });
  };

  return (
    <div className="max-w-xl space-y-5">
      <ProfileStandingSection
        onAppeal={appealStrike}
        pendingAppealIds={pendingAppealIds}
      />

      <SettingsSection
        title={t('settings.appeals.title')}
        description={t('settings.appeals.subtitle')}
        card={false}
      >
        <form
          ref={formRef}
          onSubmit={handleSubmit}
          className="rounded-xl border border-white/5 bg-white/[0.02] p-4 space-y-4"
        >
          <h3 className="text-sm font-medium text-white">
            {t('settings.appeals.create_title')}
          </h3>

          <div>
            <label htmlFor="appeal-target-type" className={FIELD_LABEL}>
              {t('settings.appeals.type')}
            </label>
            <Select
              id="appeal-target-type"
              value={targetType}
              onChange={(e) =>
                setTargetType(e.target.value as AppealTargetType)
              }
            >
              <option value="POST_REMOVAL">
                {t('settings.appeals.type_post')}
              </option>
              <option value="ACCOUNT_BAN">
                {t('settings.appeals.type_ban')}
              </option>
              <option value="BOT_LABEL">
                {t('settings.appeals.type_bot_label')}
              </option>
              <option value="STRIKE">
                {t('settings.appeals.type_strike')}
              </option>
              <option value="RESTRICTION">
                {t('settings.appeals.type_restriction')}
              </option>
              <option value="PROMOTION_REJECTION">
                {t('settings.appeals.type_promotion')}
              </option>
              <option value="AD_REJECTION">
                {t('settings.appeals.type_ad')}
              </option>
              <option value="AD_ACCESS">
                {t('settings.appeals.type_ad_access')}
              </option>
            </Select>
          </div>

          <div>
            <label htmlFor="appeal-target-id" className={FIELD_LABEL}>
              {t(
                needsTarget
                  ? 'settings.appeals.target_id_needed'
                  : 'settings.appeals.target_id',
              )}
            </label>
            <input
              id="appeal-target-id"
              type="text"
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              readOnly={targetIdLocked}
              placeholder={t('settings.appeals.target_id_placeholder')}
              className="w-full min-h-12 rounded-xl border border-white/10 bg-white/5 px-4 text-sm text-white placeholder:text-white/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/50 read-only:opacity-70"
            />
            {targetIdLocked ? (
              <p className="mt-1.5 text-xs text-white/60">
                {t('settings.appeals.target_id_from_notification')}
              </p>
            ) : null}
          </div>

          <div>
            <div className="flex justify-between items-baseline gap-3 mb-1.5">
              <label
                htmlFor="appeal-reason"
                className="text-sm font-medium text-white"
              >
                {t('settings.appeals.reason')}
              </label>
              <span
                className={`text-xs ${reason.length >= 450 ? 'text-brand-secondary' : 'text-white/60'}`}
              >
                {reason.length}/500
              </span>
            </div>
            <Textarea
              id="appeal-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={4}
              maxLength={500}
              placeholder={t('settings.appeals.reason_placeholder')}
              className="resize-none"
            />
          </div>

          <Button
            type="submit"
            variant="primary"
            disabled={!reason.trim()}
            isLoading={createMutation.isPending}
            className="button-alone"
          >
            {t('settings.appeals.submit')}
          </Button>
        </form>
      </SettingsSection>

      <SettingsSection title={t('settings.appeals.list_title')} card={false}>
        {isLoading ? (
          <div className="flex justify-center py-10">
            <LoadingSpinner size="sm" />
          </div>
        ) : appeals && appeals.length > 0 ? (
          <ul className="space-y-3">
            {appeals.map((appeal) => (
              <AppealRow key={appeal.id} appeal={appeal} />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-white/60 text-center py-8 rounded-xl border border-white/5 bg-white/[0.02]">
            {t('settings.appeals.empty')}
          </p>
        )}
      </SettingsSection>
    </div>
  );
}

function AppealRow({ appeal }: { appeal: Appeal }) {
  const { t, i18n } = useTranslation();
  const statusLabel =
    appeal.status === 'PENDING'
      ? t('settings.appeals.status_pending')
      : appeal.status === 'APPROVED'
        ? t('settings.appeals.status_approved')
        : appeal.status === 'WITHDRAWN'
          ? t('settings.appeals.status_withdrawn')
          : t('settings.appeals.status_rejected');
  const statusClass =
    appeal.status === 'PENDING'
      ? 'text-brand-accent bg-brand-accent/10 border-brand-accent/20'
      : appeal.status === 'APPROVED' || appeal.status === 'WITHDRAWN'
        ? 'text-white bg-white/10 border-white/15'
        : 'text-brand-secondary bg-brand-secondary/10 border-brand-secondary/20';
  const StatusIcon =
    appeal.status === 'PENDING'
      ? Clock
      : appeal.status === 'APPROVED'
        ? CheckCircle
        : appeal.status === 'WITHDRAWN'
          ? MinusCircle
          : XCircle;
  const typeLabel =
    appeal.targetType === 'ACCOUNT_BAN'
      ? t('settings.appeals.type_ban')
      : appeal.targetType === 'BOT_LABEL'
        ? t('settings.appeals.type_bot_label')
        : appeal.targetType === 'STRIKE'
          ? t('settings.appeals.type_strike')
          : appeal.targetType === 'RESTRICTION'
            ? t('settings.appeals.type_restriction')
            : appeal.targetType === 'PROMOTION_REJECTION'
              ? t('settings.appeals.type_promotion')
              : appeal.targetType === 'AD_REJECTION'
                ? t('settings.appeals.type_ad')
                : appeal.targetType === 'AD_ACCESS'
                  ? t('settings.appeals.type_ad_access')
                  : t('settings.appeals.type_post');

  return (
    <li className="rounded-xl border border-white/5 bg-white/[0.02] p-4 space-y-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-white">{typeLabel}</p>
          {appeal.targetId ? (
            <p className="text-xs text-white/60 font-mono mt-0.5">
              #{appeal.targetId.slice(0, 8)}
            </p>
          ) : null}
        </div>
        <span
          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-xs font-medium shrink-0 ${statusClass}`}
        >
          <StatusIcon size={12} aria-hidden />
          {statusLabel}
        </span>
      </div>
      <p className="text-sm text-white/80 leading-relaxed line-clamp-3">
        {appeal.reason}
      </p>
      {appeal.status === 'WITHDRAWN' ? (
        <p className="text-xs text-white/60">
          {t(
            appeal.targetType === 'AD_ACCESS'
              ? 'settings.appeals.access_back_hint'
              : 'settings.appeals.withdrawn_hint',
          )}
        </p>
      ) : null}
      {appeal.adminNotes ? (
        <div className="p-2.5 rounded-lg bg-brand-primary/10 border border-brand-primary/15">
          <p className="text-xs font-medium text-brand-primary-text mb-1">
            {t('settings.appeals.admin_notes')}
          </p>
          <p className="text-xs text-white/60">{appeal.adminNotes}</p>
        </div>
      ) : null}
      <p className="text-xs text-white/60">
        {formatDate(appeal.createdAt, i18n.language)}
      </p>
    </li>
  );
}
