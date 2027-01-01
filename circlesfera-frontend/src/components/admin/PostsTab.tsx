import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Download,
  ExternalLink,
  Eye,
  Flag,
  ImageIcon,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import type { AdminPost } from '../../services/admin.service';
import { adminApi, type EnhancedStats } from '../../services/admin.service';
import type { PaginatedResponse } from '../../types';
import { platformOrigin } from '../../utils/adminPanel';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { formatDay, formatNumber } from '../../utils/format';
import { queryKeys } from '../../utils/queryKeys';
import MediaThumb, { postThumbShape } from '../common/MediaThumb';
import ConfirmModal from '../modals/ConfirmModal';
import { Button } from '../ui';
import { AdminEmptyState } from './AdminEmptyState';
import { AdminFilterBar } from './AdminFilterBar';
import { AdminKpiWidget } from './AdminKpiWidget';
import { AdminListRow } from './AdminList';
import { AdminPageHeader } from './AdminPageHeader';
import { AdminSegmentedControl } from './AdminSegmentedControl';
import { AdminListSkeleton } from './AdminSkeletons';
import { AdminSplitView } from './AdminSplitView';
import { ActionButton, Pagination, SearchInput } from './AdminTable';
import {
  AdminUserFilterChip,
  useAdminQueueUserFilter,
} from './AdminUserFilterChip';
import PostDetailPanel from './PostDetailPanel';
import { useBulkDelete } from './useBulkDelete';
import { usePageInRange } from './usePageInRange';

interface Props {
  onToast: (msg: string, type: 'success' | 'error') => void;
}

export default function PostsTab({ onToast }: Props) {
  const { t, i18n } = useTranslation();
  const { userId, username, clearUserFilter } = useAdminQueueUserFilter();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [segment, setSegment] = useState(() => (userId ? 'ALL' : 'FLAGGED'));
  const [kind, setKind] = useState('ANY');
  const debouncedSearch = useDebouncedValue(search, 400);
  const queryClient = useQueryClient();

  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [selectedPostId, setSelectedPostId] = useState<string | null>(null);

  useEffect(() => {
    setSegment(userId ? 'ALL' : 'FLAGGED');
    setKind('ANY');
    setPage(1);
    setSelectedPostId(null);
  }, [userId]);

  const typeFilter = kind === 'ANY' ? undefined : kind;
  const moderationStatus = segment === 'FLAGGED' ? 'FLAGGED' : undefined;

  const { data: statsData } = useQuery<EnhancedStats>({
    queryKey: queryKeys.admin('stats', 'enhanced'),
    queryFn: () => adminApi.getEnhancedStats(),
  });

  const { data, isLoading, isFetching } = useQuery<
    PaginatedResponse<AdminPost>
  >({
    queryKey: queryKeys.admin(
      'posts',
      page,
      debouncedSearch,
      typeFilter,
      segment,
      userId,
    ),
    queryFn: () =>
      adminApi
        .getPosts(
          page,
          10,
          debouncedSearch || undefined,
          typeFilter,
          userId,
          moderationStatus,
        )
        .then((res) => res.data as PaginatedResponse<AdminPost>),
  });
  usePageInRange(page, isFetching ? undefined : data?.meta, setPage);

  const posts = data?.data ?? [];
  const selectedPost = posts.find((p) => p.id === selectedPostId) ?? null;
  const bulk = useBulkDelete({
    ids: posts.map((post) => post.id),
    remove: adminApi.bulkDeletePosts,
    onDone: () => {
      setSelectedPostId(null);
      queryClient.invalidateQueries({ queryKey: queryKeys.admin('posts') });
      queryClient.invalidateQueries({ queryKey: queryKeys.admin('stats') });
    },
    onToast,
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => adminApi.deletePost(id),
    onSuccess: (_data, id) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.admin('posts') });
      queryClient.invalidateQueries({ queryKey: queryKeys.admin('stats') });
      setDeleteId(null);
      if (selectedPostId === id) setSelectedPostId(null);
      onToast(t('admin.posts.toast_deleted'), 'success');
    },
    onError: (err) =>
      onToast(
        apiErrorMessage(err, t, 'admin.posts.toast_delete_error'),
        'error',
      ),
  });

  const handleExport = async () => {
    try {
      const res = await adminApi.exportPostsCSV();
      const blob = new Blob([res.data as BlobPart], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'circlesfera-posts.csv';
      a.click();
      URL.revokeObjectURL(url);
      onToast(t('admin.posts.toast_csv_exported'), 'success');
    } catch (err) {
      onToast(apiErrorMessage(err, t, 'admin.posts.toast_csv_error'), 'error');
    }
  };

  const noCaption = t('admin.posts.no_caption');

  return (
    <div className="space-y-2.5">
      <AdminPageHeader
        title={t('admin.posts.title')}
        subtitle={t('admin.posts.subtitle')}
        actions={
          <Button
            onClick={handleExport}
            variant="outline"
            className="text-white/80 hover:text-white border-white/10"
            aria-label={t('admin.posts.export_csv_aria')}
          >
            <Download size={16} className="mr-2" />
            {t('admin.posts.export_csv')}
          </Button>
        }
      />

      {/* KPI Dashboard */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <AdminKpiWidget
          compact
          title={t('admin.posts.kpi_total')}
          value={formatNumber(statsData?.posts, i18n.language) || '0'}
          icon={<ImageIcon size={16} />}
          trend={{
            value: statsData?.postGrowth || 0,
            label: t('admin.shared.this_month'),
          }}
        />
        <AdminKpiWidget
          compact
          title={t('admin.posts.kpi_new_week')}
          value={
            formatNumber(statsData?.newPostsThisWeek, i18n.language) || '0'
          }
          icon={<TrendingUp size={16} />}
          iconColorClass="text-green-400 bg-green-400/10"
        />
        <AdminKpiWidget
          compact
          title={t('admin.posts.kpi_reported_pct')}
          value={`${statsData?.reportedContentPercent || 0}%`}
          icon={<Flag size={16} />}
          iconColorClass="text-amber-400 bg-amber-400/10"
        />
      </div>

      <AdminFilterBar>
        <AdminSegmentedControl
          value={segment}
          onChange={(v) => {
            setSegment(v);
            setPage(1);
          }}
          ariaLabel={t('admin.posts.choice_which')}
          options={[
            { value: 'FLAGGED', label: t('admin.shared.filter_flagged') },
            { value: 'ALL', label: t('admin.shared.filter_all_recent') },
          ]}
        />
        <AdminSegmentedControl
          value={kind}
          onChange={(v) => {
            setKind(v);
            setPage(1);
          }}
          ariaLabel={t('admin.posts.choice_kind')}
          options={[
            { value: 'ANY', label: t('admin.posts.segment_type_any') },
            { value: 'POST', label: t('admin.posts.segment_type_post') },
            { value: 'FRAME', label: t('admin.posts.segment_type_frame') },
          ]}
        />
        {userId && (
          <AdminUserFilterChip username={username} onClear={clearUserFilter} />
        )}
        <div className="flex-1 min-w-0 md:max-w-xs">
          <SearchInput
            value={search}
            onChange={(v) => {
              setSearch(v);
              setPage(1);
            }}
            placeholder={t('admin.posts.search_placeholder')}
          />
        </div>
      </AdminFilterBar>

      <AdminSplitView
        hasSelection={!!selectedPost}
        onBack={() => setSelectedPostId(null)}
        onClearSelection={() => setSelectedPostId(null)}
        listAriaLabel={t('admin.posts.title')}
        list={
          <div className="flex flex-col h-full min-h-0">
            <div className="flex-1 overflow-y-auto space-y-2 pb-2">
              {isLoading ? (
                <AdminListSkeleton rows={6} />
              ) : posts.length === 0 ? (
                <AdminEmptyState
                  icon={ImageIcon}
                  title={t('admin.posts.empty_title')}
                  description={t('admin.posts.empty_description')}
                  action={
                    search.length > 0 ? (
                      <Button
                        onClick={() => {
                          setSearch('');
                          setPage(1);
                        }}
                        variant="secondary"
                        className="mt-2"
                      >
                        {t('admin.shared.clear_filters')}
                      </Button>
                    ) : undefined
                  }
                  compact
                />
              ) : (
                <>
                  {bulk.bar}
                  {posts.map((post) => (
                    <AdminListRow
                      key={post.id}
                      onClick={() => setSelectedPostId(post.id)}
                      selected={selectedPostId === post.id}
                      title={post.caption || noCaption}
                      subtitle={`@${post.user?.profile?.username || t('admin.shared.unknown')}`}
                      avatar={
                        <div className="flex items-start gap-2">
                          {bulk.box(post.id)}
                          <MediaThumb
                            src={
                              post.media?.[0]?.thumbnailUrl ||
                              post.media?.[0]?.url
                            }
                            shape={postThumbShape(post.type)}
                          />
                        </div>
                      }
                      badge={
                        <span className="px-2 py-0.5 bg-white/5 rounded-sm text-xs font-semibold text-white/80 border border-white/5">
                          {post.type}
                        </span>
                      }
                      meta={
                        <>
                          <span>
                            {formatDay(post.createdAt, i18n.language)}
                          </span>
                          {post._count && (
                            <span>
                              {t('admin.posts.likes_comments', {
                                likes: post._count.likes,
                                comments: post._count.comments,
                              })}
                            </span>
                          )}
                        </>
                      }
                      primaryAction={
                        <ActionButton
                          onClick={() => setDeleteId(post.id)}
                          label={t('admin.posts.action_delete')}
                          variant="danger"
                          icon={Trash2}
                          disabled={deleteMutation.isPending}
                        />
                      }
                      secondaryActions={[
                        {
                          label: t('admin.posts.action_preview'),
                          icon: Eye,
                          onClick: () => setSelectedPostId(post.id),
                        },
                        {
                          label: t('admin.posts.action_view_platform'),
                          icon: ExternalLink,
                          onClick: () =>
                            window.open(
                              `${platformOrigin()}/p/${post.id}`,
                              '_blank',
                              'noopener,noreferrer',
                            ),
                        },
                      ]}
                    />
                  ))}
                </>
              )}
            </div>
            <div className="shrink-0">
              <Pagination meta={data?.meta} onPageChange={setPage} />
            </div>
          </div>
        }
        detail={selectedPost ? <PostDetailPanel post={selectedPost} /> : null}
      />

      <ConfirmModal
        isOpen={deleteId !== null}
        onClose={() => setDeleteId(null)}
        onConfirm={() => deleteId && deleteMutation.mutate(deleteId)}
        title={t('admin.posts.confirm_delete_title')}
        message={t('admin.posts.confirm_delete_message')}
        confirmText={t('admin.posts.confirm_delete')}
        cancelText={t('admin.shared.cancel')}
        isDestructive={true}
        isLoading={deleteMutation.isPending}
      />
      {bulk.dialogs}
    </div>
  );
}
