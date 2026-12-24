import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Image as ImageIcon } from 'lucide-react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { CreatorPost } from '../../services/creator.service';
import { creatorApi, NOT_PROMOTABLE } from '../../services/creator.service';
import type { PaginatedResponse, Post } from '../../types';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { toAppLocale } from '../../utils/appLocale';
import { formatNumber } from '../../utils/format';
import { formatWholeEuros } from '../../utils/money';
import MediaThumb, { postThumbShape } from '../common/MediaThumb';
import { WithdrawalConsentBox } from '../payments/WithdrawalConsent';
import { Button } from '../ui';
import { Dialog } from '../ui/Dialog';
import CountryPicker from './CountryPicker';
import { CreatorViewChoice } from './CreatorPieces';
import { postFacts } from './creatorWords';
import LanguageChoice from './LanguageChoice';

// What can be spent each day and for how long: fixed choices, in euros.
const DAILY_BUDGETS = [5, 10, 25, 50] as const;
const DURATIONS = [3, 7, 14, 30] as const;

interface Props {
  // The post to promote. Without one, choosing it is the first step.
  post?: CreatorPost | Post;
  onClose: () => void;
  onToast: (msg: string, type: 'success' | 'error') => void;
}

function Thumbnail({ url, type }: { url?: string; type?: string | null }) {
  return (
    <MediaThumb
      src={url}
      shape={postThumbShape(type)}
      fallback={<ImageIcon size={18} aria-hidden />}
    />
  );
}

// A campaign for one post: which post, how much each day, for how long and,
// if wanted, where. Paying happens at the checkout it leads to.
export default function PromoteModal({ post, onClose, onToast }: Props) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const queryClient = useQueryClient();

  const [chosen, setChosen] = useState<CreatorPost | Post | null>(post ?? null);
  const [dailyBudget, setDailyBudget] = useState<number>(DAILY_BUDGETS[0]);
  const [durationDays, setDurationDays] = useState<number>(DURATIONS[1]);
  const [countries, setCountries] = useState<string[]>([]);
  const [languages, setLanguages] = useState([toAppLocale(language)]);

  const { data: posts, isLoading: loadingPosts } = useQuery<
    PaginatedResponse<CreatorPost>
  >({
    queryKey: ['creator', 'posts', 'promo-select'],
    queryFn: () => creatorApi.getPosts(1, 20).then((r) => r.data),
    enabled: !post,
  });

  // Paying needs the consent to start at once and the acknowledgement of
  // losing the withdrawal right; the button waits for the box.
  const [withdrawalConsent, setWithdrawalConsent] = useState(false);
  const mutation = useMutation({
    mutationFn: (target: CreatorPost | Post) =>
      creatorApi.createPromotion({
        withdrawalConsent: true,
        targetType: target.type?.toLowerCase() === 'frame' ? 'frame' : 'post',
        targetId: target.id,
        dailyBudget,
        durationDays,
        currency: 'EUR',
        countries: countries.length ? countries : undefined,
        languages,
      }),
    onSuccess: (response) => {
      queryClient.invalidateQueries({ queryKey: ['creator', 'promotions'] });
      const url = response.data?.url;
      if (!url) {
        onToast(t('creator.promotions.error_create'), 'error');
        return;
      }
      onToast(t('creator.promotions.redirecting'), 'success');
      window.location.href = url;
    },
    // The reason when the server gives one (content still being checked,
    // not found), else the general message.
    onError: (err: unknown) =>
      onToast(
        apiErrorMessage(err, t, 'creator.promotions.error_create'),
        'error',
      ),
  });

  // What the server works out for the choices: a range of the people it can
  // be shown to, an estimate as social networks give before buying, and the
  // exact most times the budget can show it. The people actually reached are
  // counted afterwards, in the promotions list. Both change with the choices.
  const { data: audience, isError: audienceFailed } = useQuery({
    queryKey: [
      'creator',
      'promotions',
      'audience',
      dailyBudget,
      durationDays,
      countries.join(','),
      languages.join(','),
      chosen?.id,
    ],
    queryFn: () =>
      creatorApi
        .getPromotionAudience({
          dailyBudget,
          durationDays,
          countries,
          languages,
          postId: chosen?.id ?? '',
        })
        .then((r) => r.data),
    enabled: !!chosen,
    // A refusal is asked again each time: the person may have just made the
    // post public, or its check may have ended.
    staleTime: (query) => (query.state.data?.notPromotable ? 0 : 60_000),
  });
  const refusal = NOT_PROMOTABLE.find(
    (reason) => reason === audience?.notPromotable,
  );
  // The choices wait for the first answer about the post, which may refuse
  // it. Without one they are shown all the same: the server checks the post
  // again when it is paid. Asked again for other choices, they stay.
  const [answeredFor, setAnsweredFor] = useState<string | null>(null);
  if (chosen && answeredFor !== chosen.id && (audience || audienceFailed)) {
    setAnsweredFor(chosen.id);
  }

  const total = formatWholeEuros(dailyBudget * durationDays, language);
  const titleOf = (item: CreatorPost | Post) =>
    item.caption || t('creator.post.untitled');

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={
        chosen ? t('creator.promote.title') : t('creator.promote.choose_title')
      }
      maxWidth="md"
      className="max-h-[90vh]"
    >
      {chosen ? (
        <div className="space-y-5">
          <div className="flex items-center gap-3">
            <Thumbnail url={chosen.media?.[0]?.url} type={chosen.type} />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-white truncate">
                {titleOf(chosen)}
              </p>
              {post ? null : (
                <button
                  type="button"
                  onClick={() => setChosen(null)}
                  className="min-h-11 -my-2 text-sm text-brand-primary-text hover:text-white transition-colors"
                >
                  {t('creator.promote.change_post')}
                </button>
              )}
            </div>
          </div>

          {refusal ? (
            <p role="alert" className="text-sm text-white/80 leading-relaxed">
              {t(`errors.codes.${refusal}`)}
            </p>
          ) : answeredFor !== chosen.id ? (
            <div className="space-y-2" data-testid="promote-checking" aria-busy>
              {['budget', 'days', 'countries', 'language', 'total'].map(
                (id) => (
                  <div
                    key={id}
                    className="h-16 rounded-lg bg-white/5 animate-pulse"
                  />
                ),
              )}
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <p className="text-sm text-white/80">
                  {t('creator.promote.daily_budget')}
                </p>
                <CreatorViewChoice
                  wrap
                  label={t('creator.promote.daily_budget')}
                  items={DAILY_BUDGETS.map((value) => ({
                    value: String(value),
                    label: formatWholeEuros(value, language),
                  }))}
                  value={String(dailyBudget)}
                  onChange={(value) => setDailyBudget(Number(value))}
                />
              </div>

              <div className="space-y-2">
                <p className="text-sm text-white/80">
                  {t('creator.promote.duration')}
                </p>
                <CreatorViewChoice
                  wrap
                  label={t('creator.promote.duration')}
                  items={DURATIONS.map((value) => ({
                    value: String(value),
                    label: t('creator.promote.days', { count: value }),
                  }))}
                  value={String(durationDays)}
                  onChange={(value) => setDurationDays(Number(value))}
                />
              </div>

              <div className="space-y-2">
                <label
                  htmlFor="promote-countries"
                  className="text-sm text-white/80"
                >
                  {t('creator.promote.countries')}
                </label>
                <CountryPicker
                  id="promote-countries"
                  value={countries}
                  onChange={setCountries}
                  describedBy="promote-countries-hint"
                />
                <p
                  id="promote-countries-hint"
                  className="text-xs text-white/60 leading-relaxed"
                >
                  {t('creator.promote.countries_hint')}
                </p>
              </div>

              <div className="space-y-2">
                <p className="text-sm text-white/80">
                  {t('creator.promote.language')}
                </p>
                <LanguageChoice value={languages} onChange={setLanguages} />
                <p className="text-xs text-white/60 leading-relaxed">
                  {t('creator.promote.language_hint')}
                </p>
              </div>

              <div className="pt-4 border-t border-white/10 space-y-3">
                <div
                  className="flex items-baseline justify-between gap-3"
                  aria-live="polite"
                >
                  <span className="text-sm text-white/80">
                    {t('creator.promote.audience')}
                  </span>
                  {/* A range is read whole, so it keeps to one line and the label
                  beside it wraps instead; the longer messages wrap. */}
                  <span
                    className={`text-base font-semibold text-white tabular-nums text-right${
                      audience?.peopleRange ? ' whitespace-nowrap' : ''
                    }`}
                  >
                    {audience
                      ? audience.peopleRange
                        ? t('creator.promote.people_range', {
                            count: audience.peopleRange.to,
                            from: formatNumber(
                              audience.peopleRange.from,
                              language,
                            ),
                            to: formatNumber(audience.peopleRange.to, language),
                          })
                        : t('creator.promote.audience_few')
                      : audienceFailed
                        ? t('creator.promote.audience_unknown')
                        : '…'}
                  </span>
                </div>
                <div
                  className="flex items-baseline justify-between gap-3"
                  aria-live="polite"
                >
                  <span className="text-sm text-white/80">
                    {t('creator.promote.max_shows')}
                  </span>
                  <span className="text-base font-semibold text-white tabular-nums text-right">
                    {audience
                      ? t('creator.promote.times', {
                          count: audience.maxShows,
                          formatted: formatNumber(audience.maxShows, language),
                        })
                      : audienceFailed
                        ? t('creator.promote.audience_unknown')
                        : '…'}
                  </span>
                </div>
                <p className="text-xs text-white/60 leading-relaxed">
                  {t('creator.promote.audience_hint')}
                </p>
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-sm text-white/80">
                    {t('creator.promote.total')}
                  </span>
                  <span className="flex flex-col items-end">
                    <span className="text-2xl font-semibold text-white tabular-nums tracking-tight">
                      {total}
                    </span>
                    <span className="text-xs text-white/60">
                      {t('vat.included')}
                    </span>
                  </span>
                </div>
                <p className="text-xs text-white/60 leading-relaxed">
                  {t('creator.promote.total_hint', { count: durationDays })}
                </p>
                <p className="text-xs text-white/60 leading-relaxed">
                  {t('vat.final_price')}
                </p>
                <WithdrawalConsentBox
                  checked={withdrawalConsent}
                  onChange={setWithdrawalConsent}
                />
                <Button
                  variant="primary"
                  className="button-alone"
                  disabled={!withdrawalConsent}
                  onClick={() => {
                    if (withdrawalConsent) mutation.mutate(chosen);
                  }}
                  isLoading={mutation.isPending}
                >
                  {t('creator.promote.pay', { total })}
                </Button>
                <p className="text-center text-xs text-white/60">
                  <Trans
                    i18nKey="creator.promote.terms"
                    components={{
                      terms: (
                        <Link
                          to="/terms#promotions"
                          target="_blank"
                          className="text-brand-primary-text underline hover:text-white"
                        />
                      ),
                    }}
                  />
                </p>
              </div>
            </>
          )}
        </div>
      ) : loadingPosts ? (
        <div className="space-y-2" data-testid="promote-loading">
          {['a', 'b', 'c'].map((id) => (
            <div
              key={id}
              className="h-16 rounded-lg bg-white/5 animate-pulse"
            />
          ))}
        </div>
      ) : posts?.data?.length ? (
        <ul className="-mx-2 space-y-1">
          {posts.data.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => setChosen(item)}
                className="w-full flex items-center gap-3 p-2 rounded-xl text-left hover:bg-white/5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/50"
              >
                <Thumbnail url={item.media?.[0]?.url} type={item.type} />
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-medium text-white truncate">
                    {titleOf(item)}
                  </span>
                  <span className="block mt-0.5 text-xs text-white/60 truncate">
                    {postFacts(item, t, language)[0]}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="py-8 text-center text-sm text-white/60">
          {t('creator.promote.no_posts')}
        </p>
      )}
    </Dialog>
  );
}
