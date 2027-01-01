import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence } from 'framer-motion';
import {
  Image as ImageIcon,
  Megaphone,
  Pause,
  Play,
  Plus,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { usePromotionsSale } from '../../hooks/usePromotionsOnSale';
import type {
  CancelPromotionResult,
  CreatorPost,
  CreatorPromotion,
  NotShown,
} from '../../services/creator.service';
import { creatorApi, NOT_SHOWN } from '../../services/creator.service';
import type { PaginatedResponse } from '../../types';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { formatDate, formatMoment, formatNumber } from '../../utils/format';
import { formatCents } from '../../utils/money';
import { queryKeys } from '../../utils/queryKeys';
import { sellsInApp } from '../../utils/sellsInApp';
import { postThumbShape } from '../common/MediaThumb';
import { Button, Dialog } from '../ui';
import { BUTTON_PAIR } from '../ui/buttonWidth';
import CreatorEmpty from './CreatorEmpty';
import { CreatorBadge, CreatorPager, CreatorRow } from './CreatorPieces';
import PromoteModal, { type StoryToPromote } from './PromoteModal';

function computeProgress(startDate: string, endDate: string): number {
  const start = new Date(startDate).getTime();
  const end = new Date(endDate).getTime();
  const now = Date.now();
  if (now >= end) return 100;
  if (now <= start) return 0;
  return Math.round(((now - start) / (end - start)) * 100);
}

function computeDaysLeft(endDate: string): number {
  return Math.max(
    0,
    Math.ceil((new Date(endDate).getTime() - Date.now()) / 86_400_000),
  );
}

// The different people a promotion reached; a server that does not
// send it yet gives the times it was shown.
function peopleReachedBy(promo: CreatorPromotion): number {
  return promo.peopleReached ?? promo.reach ?? 0;
}

function isActiveStatus(status: string) {
  return [
    'ACTIVE',
    'PENDING',
    'PAUSED',
    'active',
    'pending',
    'paused',
  ].includes(status);
}

// The states the server keeps, each with its words. A state it does not know
// is shown as finished: it is not running.
const STATES = [
  'PENDING',
  'ACTIVE',
  'PAUSED',
  'COMPLETED',
  'CANCELLED',
  'REJECTED',
  'FAILED',
];

function stateOf(status: string): string {
  const upper = status.toUpperCase();
  return STATES.includes(upper) ? upper : 'COMPLETED';
}

// Why a campaign that runs is shown to nobody, among the reasons with words.
function notShownOf(promo: CreatorPromotion) {
  return NOT_SHOWN.find((reason) => reason === promo.notShown);
}

const isOfStory = (promo: CreatorPromotion) => promo.targetType === 'STORY';

// What a story must have left for a promotion of it to be sold: time to pay and
// to be seen. The server decides; this only keeps from offering in vain.
const STORY_MIN_LEFT_MS = 60 * 60 * 1000;

// Whether the same may be promoted again.
function canRepeat(promo: CreatorPromotion): boolean {
  if (!isOfStory(promo)) return true;
  const { expiresAt } = promo.target ?? {};
  return (
    !!expiresAt &&
    new Date(expiresAt).getTime() - Date.now() >= STORY_MIN_LEFT_MS
  );
}

interface Props {
  onToast: (msg: string, type: 'success' | 'error' | 'info') => void;
}

export default function CreatorPromotionsTab({ onToast }: Props) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  // Promotions are bought on the web only, while they are on sale.
  const { canBuy: onSale, notOnSale } = usePromotionsSale();
  const [page, setPage] = useState(1);
  const [showNewPromo, setShowNewPromo] = useState(false);
  const [repeated, setRepeated] = useState<{
    post?: CreatorPost;
    story?: StoryToPromote;
  } | null>(null);
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { data, isLoading } = useQuery<PaginatedResponse<CreatorPromotion>>({
    queryKey: queryKeys.creator('promotions', page),
    queryFn: () => creatorApi.getPromotions(page, 10).then((r) => r.data),
  });

  const cancelMutation = useMutation({
    mutationFn: (id: string) =>
      creatorApi.cancelPromotion(id).then((r) => r.data),
    onSuccess: (result: CancelPromotionResult) => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.creator('promotions'),
      });
      if (result.refund?.status === 'succeeded' && result.refund.amount > 0) {
        onToast(
          t('creator.promotions.finished_refund', {
            amount: money(
              Math.round(result.refund.amount * 100),
              result.refund.currency,
            ),
          }),
          'success',
        );
      } else if (result.refund?.status === 'in_progress') {
        // Another try is refunding it; the amount is known once it has.
        onToast(t('creator.promotions.finished_refund_under_way'), 'success');
      } else {
        onToast(t('creator.promotions.finished'), 'success');
      }
      setConfirmCancel(null);
    },
    onError: (error) =>
      onToast(
        apiErrorMessage(error, t, 'creator.promotions.error_cancel'),
        'error',
      ),
  });

  const pauseMutation = useMutation({
    mutationFn: (id: string) => creatorApi.pausePromotion(id),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.creator('promotions'),
      });
      onToast(t('creator.promotions.paused'), 'success');
    },
    onError: (error) =>
      onToast(
        apiErrorMessage(error, t, 'creator.promotions.error_pause'),
        'error',
      ),
  });

  const resumeMutation = useMutation({
    mutationFn: (id: string) => creatorApi.resumePromotion(id),
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.creator('promotions'),
      });
      onToast(t('creator.promotions.resumed'), 'success');
    },
    onError: (error) =>
      onToast(
        apiErrorMessage(error, t, 'creator.promotions.error_resume'),
        'error',
      ),
  });

  const promos = data?.data ?? [];
  const selected = selectedId
    ? promos.find((p) => p.id === selectedId) || null
    : null;
  const money = (cents: number, currency?: string) =>
    formatCents(cents, i18n.language, currency || 'EUR');
  const nameOf = (promo: CreatorPromotion) =>
    promo.target?.caption ||
    t('creator.promotions.campaign', {
      type: t(
        isOfStory(promo)
          ? 'creator.promotions.kind_story'
          : promo.targetType === 'FRAME'
            ? 'creator.promotions.kind_frame'
            : 'creator.promotions.kind_post',
      ),
    });

  // That of a story lasts hours, not whole days: it is said when it ends.
  const timeLeft = (promo: CreatorPromotion) =>
    isOfStory(promo)
      ? t('creator.promotions.ends_on', {
          date: formatMoment(promo.endDate, i18n.language),
        })
      : t('creator.promotions.days_left', {
          count: computeDaysLeft(promo.endDate),
        });

  const notShownWords = (promo: CreatorPromotion, reason: NotShown) =>
    t(
      isOfStory(promo) &&
        reason !== 'PAYMENT_DISPUTED' &&
        reason !== 'PROFILE_SUSPENDED'
        ? `creator.promotions.not_shown.story.${reason}`
        : `creator.promotions.not_shown.${reason}`,
    );

  // Promoting the same post or story again starts a new promotion from the
  // dialog, with the fixed budgets and lengths.
  const handleRepeat = (promo: CreatorPromotion) => {
    if (isOfStory(promo)) {
      setRepeated({
        story: {
          id: promo.targetId,
          thumbnail: promo.target?.thumbnail,
          isVideo: promo.target?.isVideo,
          expiresAt: promo.target?.expiresAt,
        },
      });
      return;
    }
    setRepeated({
      post: {
        id: promo.targetId,
        type: promo.target?.type ?? promo.targetType,
        caption: promo.target?.caption ?? null,
        media: promo.target?.thumbnail
          ? [
              {
                url: promo.target.thumbnail,
                type: promo.target.isVideo ? 'video' : 'image',
              },
            ]
          : [],
      } as CreatorPost,
    });
  };

  const extendPromo = (promo: CreatorPromotion) => {
    const next = new Date(promo.endDate);
    next.setDate(next.getDate() + 1);
    creatorApi
      .updatePromotion(promo.id, { endDate: next.toISOString() })
      .then(() => {
        queryClient.invalidateQueries({
          queryKey: queryKeys.creator('promotions'),
        });
        onToast(t('creator.promotions.extended'), 'success');
      })
      .catch((error) =>
        onToast(
          apiErrorMessage(error, t, 'creator.promotions.error_edit'),
          'error',
        ),
      );
  };

  const renderDetail = (promo: CreatorPromotion) => {
    const pct = computeProgress(promo.startDate, promo.endDate);
    const state = stateOf(promo.status);
    const active = isActiveStatus(promo.status);
    const running = state === 'ACTIVE' || state === 'PAUSED';
    const notShown = notShownOf(promo);
    const clickRate =
      promo.reach > 0 ? ((promo.clicks || 0) / promo.reach) * 100 : 0;

    return (
      <div className="space-y-5">
        <div className="flex items-center gap-2 flex-wrap">
          <CreatorBadge on={state === 'ACTIVE' && !notShownOf(promo)}>
            {notShownOf(promo)
              ? t('creator.promotions.not_shown.state')
              : t(`creator.promotions.state.${state}`)}
          </CreatorBadge>
          <span className="text-xs text-white/60">
            {t('creator.promotions.started_on', {
              date: formatDate(promo.startDate, i18n.language),
            })}
          </span>
        </div>

        {notShown && (
          <p className="text-sm text-white/80 leading-relaxed">
            {notShownWords(promo, notShown)}
          </p>
        )}
        {!active &&
          promo.disputedAt &&
          !promo.refundedAt &&
          promo.budgetCents > 0 && (
            <p className="text-sm text-white/80 leading-relaxed">
              {t('creator.promotions.ended_disputed')}
            </p>
          )}

        {state === 'REJECTED' && (
          <div className="space-y-2 text-sm text-white/80 leading-relaxed">
            <p>
              {[
                promo.rejectionRule &&
                  `${t(`ad_labels.rules.${promo.rejectionRule}`)}.`,
                promo.rejectionReason,
              ]
                .filter(Boolean)
                .join(' ')}{' '}
              <Link
                to={`/accounts/appeals?targetType=PROMOTION_REJECTION&targetId=${promo.id}`}
                className="text-brand-primary-text underline hover:text-white"
              >
                {t('creator.campaigns.appeal')}
              </Link>
            </p>
            {promo.moneyBack && (
              <p>
                {t(
                  promo.moneyBack === 'DONE'
                    ? 'creator.promotions.rejected_refunded'
                    : 'creator.promotions.rejected_refund_under_way',
                )}
              </p>
            )}
          </div>
        )}

        <dl className="grid grid-cols-2 gap-x-4 gap-y-4">
          {(
            [
              [
                'creator.promotions.investment',
                money(promo.budgetCents, promo.currency),
              ],
              [
                'creator.promotions.total_reach',
                formatNumber(peopleReachedBy(promo), i18n.language),
              ],
              [
                'creator.promotions.clicks',
                formatNumber(promo.clicks ?? 0, i18n.language),
              ],
              [
                'creator.promotions.ctr',
                `${clickRate.toLocaleString(i18n.language, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })} %`,
              ],
            ] as const
          ).map(([key, value]) => (
            <div key={key}>
              <dt className="text-xs text-white/60">{t(key)}</dt>
              <dd className="mt-0.5 text-lg font-semibold text-white tabular-nums">
                {value}
              </dd>
            </div>
          ))}
        </dl>

        {active && (
          <div className="space-y-2">
            <p className="text-xs text-white/60">{timeLeft(promo)}</p>
            <div
              className="h-1.5 w-full bg-white/10 rounded-full overflow-hidden"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              aria-label={t('creator.promotions.plan_execution')}
            >
              <div
                className="h-full bg-brand-primary rounded-full"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        )}

        {active ? (
          <div className="flex flex-col gap-2">
            {/* That of a story ends with it at the latest: a day more may be
                one it does not reach. */}
            {running && !isOfStory(promo) && sellsInApp() && (
              <Button
                variant="secondary"
                className="button-alone button-alone-wide"
                onClick={() => extendPromo(promo)}
              >
                {t('creator.promotions.extend')}
              </Button>
            )}
            {state === 'ACTIVE' && (
              <Button
                variant="secondary"
                className="button-alone button-alone-wide"
                onClick={() => pauseMutation.mutate(promo.id)}
                isLoading={pauseMutation.isPending}
              >
                <Pause size={14} className="mr-2" aria-hidden />
                {t('creator.promotions.pause')}
              </Button>
            )}
            {state === 'PAUSED' && (
              <Button
                variant="secondary"
                className="button-alone button-alone-wide"
                onClick={() => resumeMutation.mutate(promo.id)}
                isLoading={resumeMutation.isPending}
              >
                <Play size={14} className="mr-2" aria-hidden />
                {t('creator.promotions.resume')}
              </Button>
            )}
            {confirmCancel === promo.id ? (
              <div className="space-y-2">
                {/* Nothing is refunded while the bank disputes the payment. */}
                {promo.budgetCents > 0 && (
                  <p className="text-white/60 text-xs leading-relaxed">
                    {notShownOf(promo) === 'PAYMENT_DISPUTED'
                      ? t('creator.promotions.cancel_disputed_hint')
                      : t('creator.promotions.cancel_refund_hint', {
                          amount: money(promo.budgetCents, promo.currency),
                        })}
                  </p>
                )}
                <div className={`${BUTTON_PAIR}`}>
                  <Button
                    variant="danger"
                    onClick={() => cancelMutation.mutate(promo.id)}
                    isLoading={cancelMutation.isPending}
                  >
                    {t('creator.promotions.confirm')}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => setConfirmCancel(null)}
                  >
                    {t('creator.promotions.no')}
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                variant="ghost"
                className="button-alone button-alone-wide text-brand-secondary"
                onClick={() => setConfirmCancel(promo.id)}
              >
                <XCircle size={14} className="mr-2" aria-hidden />
                {t('creator.promotions.stop')}
              </Button>
            )}
          </div>
        ) : (
          onSale &&
          canRepeat(promo) && (
            <Button
              variant="secondary"
              className="button-alone button-alone-wide"
              onClick={() => handleRepeat(promo)}
            >
              <RefreshCw size={14} className="mr-2" aria-hidden />
              {t('creator.promotions.repeat')}
            </Button>
          )
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4 pb-8">
      {/* On the web, while promotions are not on sale, it says so. */}
      {notOnSale && (
        <p
          className="text-sm text-white/60"
          data-testid="promotions-not-on-sale"
        >
          {t('creator.promotions.not_on_sale')}
        </p>
      )}
      {/* Promotions are bought on the web only: not in the apps. */}
      {promos.length > 0 && onSale && (
        <div className="flex justify-end">
          <Button variant="primary" onClick={() => setShowNewPromo(true)}>
            <Plus size={16} className="mr-2" aria-hidden />
            {t('creator.promotions.new_campaign')}
          </Button>
        </div>
      )}

      {isLoading ? (
        <div className="space-y-2">
          {['load-1', 'load-2', 'load-3'].map((id) => (
            <div
              key={id}
              className="h-20 md:h-15 rounded-xl animate-pulse bg-white/5 border border-white/5"
            />
          ))}
        </div>
      ) : promos.length === 0 ? (
        <CreatorEmpty
          icon={Megaphone}
          title={t('creator.promotions.no_active')}
          message={t('creator.promotions.boost_desc')}
          action={
            onSale
              ? {
                  label: t('creator.promotions.create_first'),
                  onClick: () => setShowNewPromo(true),
                }
              : undefined
          }
        />
      ) : (
        <div className="space-y-2">
          {promos.map((promo) => {
            const state = stateOf(promo.status);
            const name = nameOf(promo);
            const started = t('creator.promotions.started_on', {
              date: formatDate(promo.startDate, i18n.language),
            });
            return (
              <CreatorRow
                key={promo.id}
                mediaShape={
                  isOfStory(promo)
                    ? 'STORY'
                    : postThumbShape(promo.target?.type)
                }
                media={
                  promo.target?.thumbnail && promo.target.isVideo ? (
                    <video
                      src={promo.target.thumbnail}
                      muted
                      playsInline
                      preload="metadata"
                      className="w-full h-full object-cover"
                    />
                  ) : promo.target?.thumbnail ? (
                    <img
                      src={promo.target.thumbnail}
                      alt=""
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <ImageIcon size={20} aria-hidden />
                  )
                }
                title={name}
                facts={[
                  [
                    t('creator.promotions.left', {
                      amount: money(promo.budgetCents, promo.currency),
                    }),
                    t('creator.promotions.reached', {
                      count: peopleReachedBy(promo),
                      formatted: formatNumber(
                        peopleReachedBy(promo),
                        i18n.language,
                      ),
                    }),
                  ].join(' · '),
                  isActiveStatus(promo.status)
                    ? `${started} · ${timeLeft(promo)}`
                    : started,
                ]}
                state={
                  <CreatorBadge on={state === 'ACTIVE' && !notShownOf(promo)}>
                    {notShownOf(promo)
                      ? t('creator.promotions.not_shown.state')
                      : t(`creator.promotions.state.${state}`)}
                  </CreatorBadge>
                }
                onOpen={() => {
                  setConfirmCancel(null);
                  setSelectedId(promo.id);
                }}
                openLabel={t('creator.promotions.open_this', { name })}
              />
            );
          })}
        </div>
      )}

      <Dialog
        isOpen={!!selected}
        onClose={() => setSelectedId(null)}
        title={
          selected ? (
            <span className="line-clamp-2">{nameOf(selected)}</span>
          ) : undefined
        }
        maxWidth="md"
      >
        {selected ? renderDetail(selected) : null}
      </Dialog>

      <AnimatePresence>
        {showNewPromo && (
          <PromoteModal
            onClose={() => setShowNewPromo(false)}
            onToast={onToast}
          />
        )}
        {repeated && (
          <PromoteModal
            {...repeated}
            onClose={() => setRepeated(null)}
            onToast={onToast}
          />
        )}
      </AnimatePresence>

      <CreatorPager
        page={page}
        totalPages={data?.meta?.totalPages ?? 1}
        onChange={setPage}
      />
    </div>
  );
}
