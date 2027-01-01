import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, CheckCircle, MessageCircle, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import type { AdminComment } from '../../services/admin.service';
import { adminApi, type EnhancedStats } from '../../services/admin.service';
import type { PaginatedResponse } from '../../types';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { formatDay, formatNumber } from '../../utils/format';
import { queryKeys } from '../../utils/queryKeys';
import ConfirmModal from '../modals/ConfirmModal';
import { Button } from '../ui';
import { BUTTON_PAIR } from '../ui/buttonWidth';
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
import { useBulkDelete } from './useBulkDelete';
import { usePageInRange } from './usePageInRange';

interface Props {
  onToast: (msg: string, type: 'success' | 'error') => void;
}

export default function CommentsTab({ onToast }: Props) {
  const { t, i18n } = useTranslation();
  const { userId, username, clearUserFilter } = useAdminQueueUserFilter();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [segment, setSegment] = useState(() => (userId ? 'ALL' : 'FLAGGED'));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const debouncedSearch = useDebouncedValue(search, 400);

  useEffect(() => {
    setSegment(userId ? 'ALL' : 'FLAGGED');
    setPage(1);
    setSelectedId(null);
  }, [userId]);

  const moderationStatus = segment === 'FLAGGED' ? 'FLAGGED' : undefined;

  const { data: statsData } = useQuery<EnhancedStats>({
    queryKey: queryKeys.admin('stats', 'enhanced'),
    queryFn: () => adminApi.getEnhancedStats(),
  });

  const { data, isLoading, isFetching } = useQuery<
    PaginatedResponse<AdminComment>
  >({
    queryKey: queryKeys.admin(
      'comments',
      page,
      debouncedSearch,
      segment,
      userId,
    ),
    queryFn: () =>
      adminApi
        .getComments(
          page,
          10,
          debouncedSearch || undefined,
          userId,
          moderationStatus,
        )
        .then((r) => r.data as PaginatedResponse<AdminComment>),
  });
  usePageInRange(page, isFetching ? undefined : data?.meta, setPage);

  const comments = data?.data ?? [];
  // A comment that left the list (hidden, another page) is no longer open.
  const selected = comments.find((c) => c.id === selectedId) ?? null;
  const queryClient = useQueryClient();
  const bulk = useBulkDelete({
    ids: comments.map((comment) => comment.id),
    remove: adminApi.bulkDeleteComments,
    onDone: () => {
      setSelectedId(null);
      queryClient.invalidateQueries({ queryKey: queryKeys.admin('comments') });
    },
    onToast,
  });

  const mutation = useMutation({
    mutationFn: async (args: { id: string; action: 'delete' | 'hide' }) => {
      if (args.action === 'delete') {
        await adminApi.deleteComment(args.id);
      } else {
        await adminApi.updateModerationStatus('COMMENT', args.id, 'HIDDEN');
      }
    },
    onSuccess: (_, args) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.admin('comments') });
      queryClient.invalidateQueries({ queryKey: queryKeys.admin('stats') });
      if (args.id === selectedId && args.action === 'delete')
        setSelectedId(null);
      onToast(
        args.action === 'delete'
          ? t('admin.comments.toast_deleted')
          : t('admin.comments.toast_hidden'),
        'success',
      );
    },
    onError: (err, args) => {
      onToast(
        apiErrorMessage(
          err,
          t,
          args.action === 'delete'
            ? 'admin.comments.toast_delete_error'
            : 'admin.comments.toast_hide_error',
        ),
        'error',
      );
    },
  });

  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const noContent = t('admin.comments.no_content');

  return (
    <div className="space-y-2.5">
      <AdminPageHeader
        title={t('admin.comments.title')}
        subtitle={t('admin.comments.subtitle')}
      />

      {/* KPI Dashboard */}
      <div className="grid grid-cols-2 gap-2">
        <AdminKpiWidget
          title={t('admin.comments.kpi_engagement')}
          value={`${statsData?.engagement || 0}%`}
          icon={<MessageCircle size={16} />}
        />
        <AdminKpiWidget
          title={t('admin.comments.kpi_pending_reports')}
          value={formatNumber(statsData?.pendingReports, i18n.language) || '0'}
          icon={<Ban size={16} />}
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
          options={[
            { value: 'FLAGGED', label: t('admin.shared.filter_flagged') },
            { value: 'ALL', label: t('admin.shared.filter_all_recent') },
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
            placeholder={t('admin.comments.search_placeholder')}
          />
        </div>
      </AdminFilterBar>

      <AdminSplitView
        hasSelection={!!selected}
        onBack={() => setSelectedId(null)}
        onClearSelection={() => setSelectedId(null)}
        listAriaLabel={t('admin.comments.title')}
        list={
          <div className="flex flex-col h-full min-h-0">
            <div className="flex-1 overflow-y-auto space-y-2 pb-2">
              {isLoading ? (
                <AdminListSkeleton rows={6} />
              ) : comments.length === 0 ? (
                <AdminEmptyState
                  icon={MessageCircle}
                  title={
                    search.length > 0
                      ? t('admin.comments.empty_title')
                      : t('admin.comments.empty_title')
                  }
                  description={
                    search.length > 0
                      ? t('admin.comments.empty_description')
                      : t('admin.comments.empty_description')
                  }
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
                  {comments.map((comment) => (
                    <AdminListRow
                      key={comment.id}
                      onClick={() => setSelectedId(comment.id)}
                      selected={selectedId === comment.id}
                      title={comment.content || noContent}
                      subtitle={`@${
                        comment.user?.profile?.username ||
                        t('admin.shared.unknown')
                      } • ${formatDay(comment.createdAt, i18n.language)}`}
                      avatar={
                        <div className="flex items-start gap-2">
                          {bulk.box(comment.id)}
                          <div className="w-10 h-10 rounded-full bg-white/5 flex items-center justify-center text-white/60">
                            {comment.user?.profile?.username
                              ?.charAt(0)
                              .toUpperCase() || '?'}
                          </div>
                        </div>
                      }
                      primaryAction={
                        <div className="flex gap-1">
                          <ActionButton
                            onClick={() =>
                              mutation.mutate({
                                id: comment.id,
                                action: 'hide',
                              })
                            }
                            label={t('admin.comments.action_hide')}
                            variant="ghost"
                            icon={Ban}
                            disabled={mutation.isPending}
                            iconOnly
                          />
                          <ActionButton
                            onClick={() => setConfirmDelete(comment.id)}
                            label={t('admin.comments.action_delete')}
                            variant="danger"
                            icon={Trash2}
                            disabled={mutation.isPending}
                            iconOnly
                          />
                        </div>
                      }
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
        detail={
          selected ? (
            <div className="p-3 sm:p-4">
              <h3 className="text-xl font-bold text-white mb-4">
                {t('admin.comments.detail_title')}
              </h3>
              <div className="space-y-2.5">
                <div className="p-4 bg-white/5 rounded-xl border border-white/10">
                  <p className="text-white/80">
                    {selected.content || noContent}
                  </p>
                </div>
                <div className={BUTTON_PAIR}>
                  <Button
                    variant="secondary"
                    onClick={() =>
                      mutation.mutate({ id: selected.id, action: 'hide' })
                    }
                    disabled={mutation.isPending}
                  >
                    <Ban size={16} className="mr-2" />
                    {t('admin.comments.action_hide')}
                  </Button>
                  <Button
                    variant="danger"
                    onClick={() => setConfirmDelete(selected.id)}
                    disabled={mutation.isPending}
                  >
                    <Trash2 size={16} className="mr-2" />
                    {t('admin.comments.action_delete')}
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <AdminEmptyState
              icon={CheckCircle}
              title={t('admin.shared.select_item_title')}
              description={t('admin.shared.select_item_description')}
            />
          )
        }
      />

      <ConfirmModal
        isOpen={confirmDelete !== null}
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete)
            mutation.mutate({ id: confirmDelete, action: 'delete' });
          setConfirmDelete(null);
        }}
        title={t('admin.comments.confirm_delete_title')}
        message={t('admin.comments.confirm_delete_message')}
        confirmText={t('admin.comments.confirm_delete')}
        cancelText={t('admin.shared.cancel')}
        isDestructive={true}
        isLoading={mutation.isPending}
      />
      {bulk.dialogs}
    </div>
  );
}
