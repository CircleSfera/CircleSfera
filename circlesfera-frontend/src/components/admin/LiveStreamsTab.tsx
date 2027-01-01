import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Radio, StopCircle, Users } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AdminLiveStream } from '../../services/admin.service';
import { adminApi } from '../../services/admin.service';
import type { PaginatedResponse } from '../../types';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { formatNumber } from '../../utils/format';
import { queryKeys } from '../../utils/queryKeys';
import MediaThumb from '../common/MediaThumb';
import ConfirmModal from '../modals/ConfirmModal';
import { AdminEmptyState } from './AdminEmptyState';
import { AdminFilterBar } from './AdminFilterBar';
import { AdminKpiWidget } from './AdminKpiWidget';
import { AdminListRow } from './AdminList';
import { AdminPageHeader } from './AdminPageHeader';
import { AdminSegmentedControl } from './AdminSegmentedControl';
import { AdminListSkeleton } from './AdminSkeletons';
import { AdminSplitView } from './AdminSplitView';
import { Pagination } from './AdminTable';
import {
  AdminUserFilterChip,
  useAdminQueueUserFilter,
} from './AdminUserFilterChip';
import { adminToast } from './adminToast';
import LiveStreamDetailPanel from './LiveStreamDetailPanel';
import { usePageInRange } from './usePageInRange';

export default function LiveStreamsTab() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const { userId, username, clearUserFilter } = useAdminQueueUserFilter();
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState(() =>
    userId ? '' : 'LIVE',
  );
  const [confirmEndId, setConfirmEndId] = useState<string | null>(null);
  const [warnHostId, setWarnHostId] = useState<string | null>(null);
  const [selectedStream, setSelectedStream] = useState<AdminLiveStream | null>(
    null,
  );

  useEffect(() => {
    setStatusFilter(userId ? '' : 'LIVE');
    setPage(1);
    setSelectedStream(null);
  }, [userId]);

  const { data, isLoading, isFetching } = useQuery<
    PaginatedResponse<AdminLiveStream>
  >({
    queryKey: queryKeys.admin('livestreams', page, statusFilter, userId),
    queryFn: () =>
      adminApi
        .getLiveStreams(page, 10, statusFilter || undefined, userId)
        .then((res) => res.data as PaginatedResponse<AdminLiveStream>),
  });
  usePageInRange(page, isFetching ? undefined : data?.meta, setPage);

  const streams = data?.data ?? [];
  const activeStreams = streams.filter((s) => s.status === 'LIVE');
  const totalViewers = activeStreams.reduce(
    (acc, s) => acc + (s.viewerCount || 0),
    0,
  );

  const endStreamMutation = useMutation({
    mutationFn: (id: string) => adminApi.endLiveStream(id),
    onSuccess: (_data, id) => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.admin('livestreams'),
      });
      setConfirmEndId(null);
      // The open panel holds the stream as it was listed: still live.
      setSelectedStream((open) => (open?.id === id ? null : open));
      adminToast(t('admin.live.toast_ended'), 'success');
    },
    onError: (err) => {
      adminToast(
        apiErrorMessage(err, t, 'admin.live.toast_end_error'),
        'error',
      );
    },
  });

  const warnHostMutation = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) =>
      adminApi.warnLiveHost(id, reason),
    onSuccess: () => {
      setWarnHostId(null);
      adminToast(t('admin.live.toast_warned'), 'success');
    },
    onError: (err) => {
      adminToast(
        apiErrorMessage(err, t, 'admin.live.toast_warn_error'),
        'error',
      );
    },
  });

  return (
    <div className="space-y-2.5">
      <AdminPageHeader
        title={t('admin.lives.title')}
        subtitle={t('admin.lives.subtitle')}
      />

      {/* Summary Widgets */}
      <div className="grid grid-cols-2 gap-2">
        <AdminKpiWidget
          title={t('admin.lives.kpi_active')}
          value={activeStreams.length}
          icon={<Radio size={16} />}
          iconColorClass="text-red-500 bg-red-500/10"
        />
        <AdminKpiWidget
          title={t('admin.lives.kpi_viewers')}
          value={formatNumber(totalViewers, i18n.language)}
          icon={<Users size={16} />}
          iconColorClass="text-brand-primary-text bg-brand-primary/10"
        />
      </div>

      <AdminFilterBar>
        <AdminSegmentedControl
          value={statusFilter}
          onChange={(v) => {
            setStatusFilter(v);
            setPage(1);
          }}
          options={[
            { value: 'LIVE', label: t('admin.lives.status_live') },
            { value: 'ENDED', label: t('admin.lives.status_ended') },
            { value: '', label: t('admin.lives.status_all') },
          ]}
        />
        {userId && (
          <AdminUserFilterChip username={username} onClear={clearUserFilter} />
        )}
      </AdminFilterBar>

      <AdminSplitView
        hasSelection={!!selectedStream}
        onBack={() => setSelectedStream(null)}
        onClearSelection={() => setSelectedStream(null)}
        listAriaLabel={t('admin.lives.title')}
        list={
          <div className="flex flex-col h-full min-h-0">
            <div className="flex-1 overflow-y-auto space-y-2 pb-2">
              {isLoading ? (
                <AdminListSkeleton rows={4} />
              ) : streams.length === 0 ? (
                <AdminEmptyState
                  icon={Radio}
                  title={t('admin.lives.empty_title')}
                  description={t('admin.lives.empty_description')}
                  compact
                />
              ) : (
                streams.map((stream) => (
                  <AdminListRow
                    key={stream.id}
                    onClick={() => setSelectedStream(stream)}
                    selected={selectedStream?.id === stream.id}
                    title={stream.title || t('admin.shared.unknown')}
                    subtitle={`@${stream.host?.profile?.username || t('admin.shared.unknown')}`}
                    avatar={
                      <MediaThumb shape="LIVE" fallback={<Radio size={20} />} />
                    }
                    badge={
                      <span
                        className={`px-2 py-0.5 rounded-sm text-xs font-semibold ${
                          stream.status === 'LIVE'
                            ? 'bg-red-500/20 text-red-400 border border-red-500/30'
                            : 'bg-white/5 text-white/60 border border-white/5'
                        }`}
                      >
                        {t(`admin.lives.state.${stream.status}`, {
                          defaultValue: stream.status,
                        })}
                      </span>
                    }
                    meta={
                      stream.status === 'LIVE' && (
                        <div className="flex items-center text-red-400">
                          <Users size={14} className="mr-1" />
                          {stream.viewerCount || 0}
                        </div>
                      )
                    }
                    // Ending a stream is not the visible action of a row: it
                    // waits in the row menu, with its confirmation.
                    secondaryActions={
                      stream.status === 'LIVE'
                        ? [
                            {
                              label: t('admin.lives.action_end'),
                              variant: 'danger',
                              icon: StopCircle,
                              disabled: endStreamMutation.isPending,
                              onClick: () => setConfirmEndId(stream.id),
                            },
                          ]
                        : undefined
                    }
                  />
                ))
              )}
            </div>
            <div className="shrink-0">
              <Pagination meta={data?.meta} onPageChange={setPage} />
            </div>
          </div>
        }
        detailAriaLabel={t('admin.lives.record_title')}
        detail={
          selectedStream && (
            <LiveStreamDetailPanel
              stream={selectedStream}
              onEndStream={(id) => setConfirmEndId(id)}
              onWarnHost={(id) => setWarnHostId(id)}
            />
          )
        }
      />

      <ConfirmModal
        isOpen={confirmEndId !== null}
        onClose={() => setConfirmEndId(null)}
        onConfirm={() => confirmEndId && endStreamMutation.mutate(confirmEndId)}
        title={t('admin.lives.confirm_end_title')}
        message={t('admin.lives.confirm_end_message')}
        confirmText={t('admin.lives.action_end')}
        cancelText={t('admin.shared.cancel')}
        isDestructive={true}
        isLoading={endStreamMutation.isPending}
      />

      <ConfirmModal
        isOpen={warnHostId !== null}
        onClose={() => setWarnHostId(null)}
        onConfirm={(reason) => {
          if (warnHostId && reason)
            warnHostMutation.mutate({ id: warnHostId, reason });
        }}
        title={t('admin.live.warn_host')}
        message={t('admin.live.warn_host_message')}
        confirmText={t('admin.live.warn_host_confirm')}
        cancelText={t('admin.shared.cancel')}
        isLoading={warnHostMutation.isPending}
        showInput
        inputRequired
        inputLabel={t('admin.live.warn_host_reason')}
      />
    </div>
  );
}
