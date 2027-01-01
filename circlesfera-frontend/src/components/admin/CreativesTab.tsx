import {
  AD_REVIEW_STATUSES,
  type AdReviewItem,
  type AdReviewStatus,
  type DecideAdInput,
  type WithdrawAdAccessInput,
} from '@circlesfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle, Image as ImageIcon, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { creativeReviewApi } from '../../services/creativeReview.service';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { formatWaiting } from '../../utils/format';
import { queryKeys } from '../../utils/queryKeys';
import MediaThumb, { postThumbShape } from '../common/MediaThumb';
import { Button } from '../ui';
import AdAccessWithdrawals from './AdAccessWithdrawals';
import { AdminEmptyState } from './AdminEmptyState';
import { AdminFilterBar } from './AdminFilterBar';
import { AdminListRow } from './AdminList';
import { AdminPageHeader } from './AdminPageHeader';
import { AdminSegmentedControl } from './AdminSegmentedControl';
import { AdminListSkeleton } from './AdminSkeletons';
import { AdminSplitView } from './AdminSplitView';
import { Pagination } from './AdminTable';
import { adminToast } from './adminToast';
import CreativeCase, { CreativeState } from './CreativeCase';
import { usePageInRange } from './usePageInRange';

const PAGE_SIZE = 20;
const QUERY_KEY = queryKeys.admin('creatives');
// Next to the states of the ads, the advertisers with no access.
const NO_ACCESS = 'NO_ACCESS';

// The ads of the paid campaigns: staff approve or reject each one before it
// is shown, and may reject later one they approved.
export default function CreativesTab() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  // A queue opens on what waits.
  const [view, setView] = useState<AdReviewStatus>('PENDING');
  const [noAccess, setNoAccess] = useState(false);
  const [page, setPage] = useState(1);
  // The ad as it was when it was opened. The list is read again by itself,
  // and what is decided is what was looked at.
  const [opened, setOpened] = useState<AdReviewItem | null>(null);

  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: [...QUERY_KEY, view, page],
    queryFn: () => creativeReviewApi.list(view, page, PAGE_SIZE),
    enabled: !noAccess,
  });
  const ads = data?.data ?? [];
  usePageInRange(page, isFetching ? undefined : data?.meta, setPage);
  const current = ads.find((ad) => ad.id === opened?.id);
  const changed = !!current && current.submittedAt !== opened?.submittedAt;
  // Of the same version, what keeps it from being approved may have changed.
  const selected = changed ? opened : (current ?? opened);

  const decide = useMutation({
    mutationFn: ({ id, input }: { id: string; input: DecideAdInput }) =>
      creativeReviewApi.decide(id, input),
    onSuccess: (_ad, { id, input }) => {
      adminToast(t(`admin.creatives.done.${input.decision}`), 'success');
      // Another ad may have been opened meanwhile: it stays.
      setOpened((ad) => (ad?.id === id ? null : ad));
    },
    onError: (error) =>
      adminToast(
        apiErrorMessage(error, t, 'admin.creatives.decide_failed'),
        'error',
      ),
    // Refused, the ad may have changed: it is read again before another try.
    onSettled: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });

  const withdraw = useMutation({
    mutationFn: (input: WithdrawAdAccessInput) =>
      creativeReviewApi.withdraw(input),
    onSuccess: () => {
      adminToast(t('admin.creatives.access.withdrawn'), 'success');
      setOpened(null);
    },
    onError: (error) =>
      adminToast(
        apiErrorMessage(error, t, 'admin.creatives.access.failed'),
        'error',
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });

  const thumb = ({ post }: AdReviewItem) => {
    const [first] = post?.media ?? [];
    return (
      <MediaThumb
        src={first?.thumbnailUrl ?? first?.url}
        video={first?.type === 'video' && !first.thumbnailUrl}
        shape={postThumbShape(post?.type)}
        fallback={<ImageIcon size={16} aria-hidden />}
      />
    );
  };

  return (
    <div className="space-y-2.5">
      <AdminPageHeader
        title={t('admin.creatives.title')}
        subtitle={t('admin.creatives.subtitle')}
      />

      <AdminFilterBar>
        <AdminSegmentedControl
          value={noAccess ? NO_ACCESS : view}
          onChange={(next) => {
            setNoAccess(next === NO_ACCESS);
            if (next !== NO_ACCESS) setView(next as AdReviewStatus);
            setPage(1);
            setOpened(null);
          }}
          options={[...AD_REVIEW_STATUSES, NO_ACCESS].map((status) => ({
            value: status,
            label: t(`admin.creatives.filter.${status}`),
          }))}
        />
      </AdminFilterBar>

      {noAccess ? (
        <AdAccessWithdrawals />
      ) : (
        <AdminSplitView
          hasSelection={!!selected}
          onBack={() => setOpened(null)}
          listAriaLabel={t('admin.creatives.title')}
          detailAriaLabel={t('admin.creatives.case_title')}
          list={
            isLoading ? (
              <AdminListSkeleton rows={4} />
            ) : isError ? (
              <AdminEmptyState
                icon={ImageIcon}
                title={t('admin.creatives.load_failed')}
                action={
                  <Button
                    variant="secondary"
                    isLoading={isFetching}
                    onClick={() => void refetch()}
                  >
                    <RefreshCw size={14} aria-hidden />
                    {t('admin.creatives.retry')}
                  </Button>
                }
                compact
              />
            ) : ads.length === 0 ? (
              <AdminEmptyState
                icon={CheckCircle}
                title={t(`admin.creatives.empty.${view}`)}
                compact
              />
            ) : (
              <div className="space-y-2">
                {ads.map((ad) => (
                  <AdminListRow
                    key={ad.id}
                    onClick={() => setOpened(ad)}
                    selected={opened?.id === ad.id}
                    avatar={thumb(ad)}
                    title={ad.name}
                    subtitle={`@${ad.advertiser.username} · ${ad.campaign.name}`}
                    meta={formatWaiting(
                      ad.review.reviewedAt ?? ad.submittedAt,
                      i18n.language,
                      t,
                    )}
                    badge={<CreativeState status={ad.review.status} />}
                  />
                ))}
                <Pagination meta={data?.meta} onPageChange={setPage} />
              </div>
            )
          }
          detail={
            selected && (
              // Another version of the ad starts its review again.
              <CreativeCase
                key={`${selected.id}:${selected.submittedAt}`}
                ad={selected}
                deciding={decide.isPending || withdraw.isPending}
                onWithdraw={(reason, explanation) =>
                  withdraw.mutate({
                    profileId: selected.advertiser.profileId,
                    reason,
                    explanation,
                  })
                }
                onSeeChanges={changed ? () => setOpened(current) : undefined}
                onDecide={(input) => decide.mutate({ id: selected.id, input })}
              />
            )
          }
        />
      )}
    </div>
  );
}
