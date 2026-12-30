import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Image as ImageIcon } from 'lucide-react';
import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type {
  CreatorPost,
  NotPromotable,
} from '../../services/creator.service';
import {
  creatorApi,
  LONGER_THAN_STORY,
  NOT_PROMOTABLE,
  STORY_NOT_PROMOTABLE,
} from '../../services/creator.service';
import type { PaginatedResponse, Post } from '../../types';
import {
  apiErrorCode,
  apiErrorMessage,
  isIdentityVerificationRequired,
} from '../../utils/apiErrorMessage';
import { toAppLocale } from '../../utils/appLocale';
import { formatMoment, formatNumber } from '../../utils/format';
import { promptIdentityVerification } from '../../utils/identityVerification';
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
// A story lasts two days at most, so it has choices of its own.
const STORY_DURATIONS = [1, 2] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface StoryToPromote {
  id: string;
  thumbnail?: string | null;
  // The thumbnail is the video itself: its first frame shows.
  isVideo?: boolean;
  // When it is known, the days it does not reach cannot be chosen.
  expiresAt?: Date | string;
}

interface Props {
  // What to promote: a post or a story. With neither, choosing a post is the
  // first step.
  post?: CreatorPost | Post;
  story?: StoryToPromote;
  onClose: () => void;
  onToast: (msg: string, type: 'success' | 'error') => void;
}

// The first picture of a post. A video with no cover shows its first frame.
function PostThumbnail({ post }: { post: CreatorPost | Post | null }) {
  const first:
    | { url: string; thumbnailUrl?: string | null; type?: string }
    | undefined = post?.media?.[0];
  return (
    <MediaThumb
      src={first?.thumbnailUrl || first?.url}
      video={first?.type === 'video' && !first.thumbnailUrl}
      shape={postThumbShape(post?.type)}
      fallback={<ImageIcon size={18} aria-hidden />}
    />
  );
}

// A campaign for one post or story: which, how much each day, for how long
// and, if wanted, where. Paying happens at the checkout it leads to.
export default function PromoteModal({ post, story, onClose, onToast }: Props) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const queryClient = useQueryClient();

  const [chosen, setChosen] = useState<CreatorPost | Post | null>(post ?? null);
  const promotedId = story?.id ?? chosen?.id;
  const [dailyBudget, setDailyBudget] = useState<number>(DAILY_BUDGETS[0]);
  const [chosenDays, setChosenDays] = useState<number>(
    story ? STORY_DURATIONS[0] : DURATIONS[1],
  );
  // A story with a day or less left is promoted for one day, whatever was
  // chosen: by the end it is known to have, or as the server says.
  const [saidTooLong, setSaidTooLong] = useState(false);
  const onlyOneDay =
    !!story &&
    (saidTooLong ||
      (!!story.expiresAt &&
        new Date(story.expiresAt).getTime() - Date.now() <= DAY_MS));
  const durationDays = onlyOneDay ? STORY_DURATIONS[0] : chosenDays;
  const [countries, setCountries] = useState<string[]>([]);
  const [languages, setLanguages] = useState([toAppLocale(language)]);

  const { data: posts, isLoading: loadingPosts } = useQuery<
    PaginatedResponse<CreatorPost>
  >({
    queryKey: ['creator', 'posts', 'promo-select'],
    queryFn: () => creatorApi.getPosts(1, 20).then((r) => r.data),
    enabled: !post && !story,
  });

  // Why it is not promoted, in words. That of what not everyone sees is not
  // the same for a story and for a post.
  const reasons: readonly NotPromotable[] = story
    ? STORY_NOT_PROMOTABLE
    : NOT_PROMOTABLE;
  const refusalWords = (code: NotPromotable) =>
    story && code === 'PROMOTION_CONTENT_NOT_PUBLIC'
      ? t('creator.promote.story.not_public')
      : t(`errors.codes.${code}`);

  // Paying needs the consent to start at once and the acknowledgement of
  // losing the withdrawal right; the button waits for the box.
  const [withdrawalConsent, setWithdrawalConsent] = useState(false);
  const mutation = useMutation({
    mutationFn: (targetId: string) =>
      creatorApi.createPromotion({
        withdrawalConsent: true,
        targetType: story
          ? 'story'
          : chosen?.type?.toLowerCase() === 'frame'
            ? 'frame'
            : 'post',
        targetId,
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
    // not found), else the general message. What can be promoted is asked
    // again: the window then says it too, or offers only the days left.
    onError: (err: unknown) => {
      if (isIdentityVerificationRequired(err)) {
        onClose();
        promptIdentityVerification(t, err);
        return;
      }
      const refused = reasons.find((reason) => reason === apiErrorCode(err));
      onToast(
        refused
          ? refusalWords(refused)
          : apiErrorMessage(err, t, 'creator.promotions.error_create'),
        'error',
      );
      queryClient.invalidateQueries({
        queryKey: ['creator', 'promotions', 'audience'],
      });
    },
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
      promotedId,
    ],
    queryFn: () =>
      creatorApi
        .getPromotionAudience({
          dailyBudget,
          durationDays,
          countries,
          languages,
          ...(story ? { storyId: story.id } : { postId: chosen?.id ?? '' }),
        })
        .then((r) => r.data),
    enabled: !!promotedId,
    // A refusal is asked again each time: the person may have just made the
    // post public, or its check may have ended.
    staleTime: (query) => (query.state.data?.notPromotable ? 0 : 60_000),
  });
  const refusal = reasons.find((reason) => reason === audience?.notPromotable);
  if (audience?.notPromotable === LONGER_THAN_STORY && !saidTooLong) {
    setSaidTooLong(true);
  }
  // The choices wait for the first answer about the post, which may refuse
  // it. Without one they are shown all the same: the server checks the post
  // again when it is paid. Asked again for other choices, they stay.
  const [answeredFor, setAnsweredFor] = useState<string | null>(null);
  if (
    promotedId &&
    answeredFor !== promotedId &&
    (audience || audienceFailed)
  ) {
    setAnsweredFor(promotedId);
  }

  // When what is paid now ends. That of a story is the moment the server
  // gives, which is the end of the story when it comes first.
  const endWords = () => {
    const endsAt = audience?.endsAt;
    if (!story) return t('creator.promote.total_hint', { count: durationDays });
    if (!endsAt)
      return t('creator.promote.story.ends_first', { count: durationDays });
    const withStory =
      !!story.expiresAt &&
      new Date(endsAt).getTime() >= new Date(story.expiresAt).getTime();
    return t(
      withStory
        ? 'creator.promote.story.ends_with_it'
        : 'creator.promote.story.ends_on',
      { date: formatMoment(endsAt, language) },
    );
  };

  const total = formatWholeEuros(dailyBudget * durationDays, language);
  const titleOf = (item: CreatorPost | Post) =>
    item.caption || t('creator.post.untitled');

  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={
        story
          ? t('creator.promote.story.title')
          : chosen
            ? t('creator.promote.title')
            : t('creator.promote.choose_title')
      }
      maxWidth="md"
      className="max-h-[90vh]"
      // Over the buttons a highlight keeps over the story it plays.
      overlayClassName="z-70"
    >
      {promotedId ? (
        <div className="space-y-5">
          <div className="flex items-center gap-3">
            {story ? (
              <MediaThumb
                src={story.thumbnail}
                video={story.isVideo}
                shape="STORY"
                fallback={<ImageIcon size={18} aria-hidden />}
              />
            ) : (
              <PostThumbnail post={chosen} />
            )}
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-white truncate">
                {chosen ? titleOf(chosen) : t('story.yours')}
              </p>
              {post || story ? null : (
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
              {refusalWords(refusal)}
            </p>
          ) : answeredFor !== promotedId ? (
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
                  items={(story ? STORY_DURATIONS : DURATIONS).map((value) => ({
                    value: String(value),
                    label: t('creator.promote.days', { count: value }),
                    disabled: onlyOneDay && value > 1,
                  }))}
                  value={String(durationDays)}
                  onChange={(value) => setChosenDays(Number(value))}
                  describedBy={onlyOneDay ? 'promote-days-hint' : undefined}
                />
                {onlyOneDay && (
                  <p
                    id="promote-days-hint"
                    className="text-xs text-white/60 leading-relaxed"
                  >
                    {t('creator.promote.story.only_one_day')}
                  </p>
                )}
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
                  {endWords()}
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
                    if (withdrawalConsent) mutation.mutate(promotedId);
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
                <PostThumbnail post={item} />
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
