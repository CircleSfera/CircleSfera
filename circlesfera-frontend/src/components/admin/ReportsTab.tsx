import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertOctagon,
  Bot,
  Check,
  Gavel,
  Ghost,
  Hand,
  Trash2,
  UserMinus,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import type { AdminReport } from '../../services/admin.service';
import { adminApi } from '../../services/admin.service';
import { useAdminAuthStore } from '../../stores/adminAuthStore';
import type { PaginatedResponse } from '../../types';
import { platformOrigin } from '../../utils/adminPanel';
import { formatDateTime, formatDay, formatWaiting } from '../../utils/format';
import MediaThumb, {
  postThumbShape,
  type ThumbShape,
} from '../common/MediaThumb';
import ConfirmModal from '../modals/ConfirmModal';
import { Button } from '../ui';
import { AdminEmptyState } from './AdminEmptyState';
import { AdminFilterBar } from './AdminFilterBar';
import { AdminListRow } from './AdminList';
import { AdminPageHeader } from './AdminPageHeader';
import { AdminListSkeleton } from './AdminSkeletons';
import { AdminSplitView } from './AdminSplitView';
import {
  ActionButton,
  FilterDropdown,
  Pagination,
  SearchInput,
  StatusBadge,
} from './AdminTable';
import {
  AdminUserFilterChip,
  useAdminQueueUserFilter,
} from './AdminUserFilterChip';
import { adminTabPath } from './adminNav';
import { usePageInRange } from './usePageInRange';
import { useShownSelection } from './useShownSelection';

// Where the reported post or profile is seen by participants. The staff
// sites do not serve those pages, and the other kinds have no page of
// their own.
function originalAddress(report: AdminReport): string | null {
  if (report.targetType === 'POST') {
    return `${platformOrigin()}/p/${report.targetId}`;
  }
  if (report.targetType === 'USER' && report.targetContent?.author) {
    return `${platformOrigin()}/${report.targetContent.author}`;
  }
  return null;
}

interface Props {
  onToast: (msg: string, type: 'success' | 'error') => void;
}

// A reported story or Frame is upright; a person or a comment square.
function reportThumbShape(report: AdminReport): ThumbShape {
  if (report.targetType === 'STORY') return 'STORY';
  if (report.targetType === 'POST') {
    return postThumbShape(report.targetContent?.type);
  }
  return 'SQUARE';
}

export default function ReportsTab({ onToast }: Props) {
  const { t, i18n } = useTranslation();
  const targetName = (targetType: string) =>
    t(`admin.audit.targets.${targetType}`, { defaultValue: targetType });
  const navigate = useNavigate();
  const { userId, username, clearUserFilter } = useAdminQueueUserFilter();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState(() =>
    userId ? '' : 'PENDING',
  );
  const [mineOnly, setMineOnly] = useState(false);
  const adminId = useAdminAuthStore((s) => s.admin?.id);
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [internalNotes, setInternalNotes] = useState('');
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  }>({ isOpen: false, title: '', message: '', onConfirm: () => {} });
  const debouncedSearch = useDebouncedValue(search, 400);
  const queryClient = useQueryClient();

  const assignedAdminId = mineOnly && adminId ? adminId : undefined;

  const { data, isLoading, isFetching } = useQuery<
    PaginatedResponse<AdminReport>
  >({
    queryKey: [
      'admin',
      'reports',
      page,
      debouncedSearch,
      statusFilter,
      userId,
      assignedAdminId,
    ],
    queryFn: () =>
      adminApi
        .getReports(
          page,
          10,
          debouncedSearch || undefined,
          statusFilter || undefined,
          userId,
          assignedAdminId,
        )
        .then((res) => res.data as PaginatedResponse<AdminReport>),
  });
  usePageInRange(page, isFetching ? undefined : data?.meta, setPage);

  const reports = data?.data ?? [];
  const [selectedIds, setSelectedIds] = useShownSelection(
    reports.map((r) => r.id),
  );
  const selectedReport = reports.find((r) => r.id === selectedReportId);

  useEffect(() => {
    setStatusFilter(userId ? '' : 'PENDING');
    setPage(1);
    setSelectedReportId(null);
    setSelectedIds(new Set());
  }, [userId, setSelectedIds]);

  useEffect(() => {
    setInternalNotes(selectedReport?.internalNotes ?? '');
  }, [selectedReport?.internalNotes]);

  const updateMutation = useMutation({
    mutationFn: ({
      id,
      status,
      internalNotes: notes,
    }: {
      id: string;
      status: string;
      internalNotes?: string;
      keepSelection?: boolean;
    }) => adminApi.updateReport(id, { status, internalNotes: notes }),
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'reports'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'stats'] });
      if (!variables.keepSelection && selectedReportId === variables.id) {
        setSelectedReportId(null);
      }
      onToast(t('admin.reports.toast_updated'), 'success');
    },
    onError: () => onToast(t('admin.reports.toast_update_error'), 'error'),
  });

  const claimMutation = useMutation({
    mutationFn: (id: string) => adminApi.claimReport(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'reports'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'stats'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'trust-queue'] });
      onToast(t('admin.reports.toast_claimed'), 'success');
    },
    onError: (err: unknown) => {
      // The API client rejects with { status, data }, data being the error body.
      const code = (err as { data?: { errorCode?: string } } | null)?.data
        ?.errorCode;
      onToast(
        code === 'REPORT_ALREADY_CLAIMED'
          ? t('admin.reports.toast_claim_conflict')
          : t('admin.reports.toast_claim_error'),
        'error',
      );
    },
  });

  const unclaimMutation = useMutation({
    mutationFn: (id: string) => adminApi.unclaimReport(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'reports'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'stats'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'trust-queue'] });
      onToast(t('admin.reports.toast_unclaimed'), 'success');
    },
    onError: () => onToast(t('admin.reports.toast_unclaim_error'), 'error'),
  });

  const reassignMutation = useMutation({
    mutationFn: ({ id, toAdminId }: { id: string; toAdminId: string }) =>
      adminApi.reassignReport(id, toAdminId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'reports'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'stats'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'trust-queue'] });
      onToast(t('admin.reports.toast_reassigned'), 'success');
    },
    onError: () => onToast(t('admin.reports.toast_reassign_error'), 'error'),
  });

  const penaltyMutation = useMutation({
    mutationFn: ({
      id,
      action,
    }: {
      id: string;
      action: 'IGNORE' | 'STRIKE' | 'BAN';
    }) => adminApi.resolveReportWithPenalty(id, action),
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'reports'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'stats'] });
      if (selectedReportId === variables.id) setSelectedReportId(null);
      const msgs = {
        IGNORE: t('admin.reports.toast_ignore'),
        STRIKE: t('admin.reports.toast_strike'),
        BAN: t('admin.reports.toast_ban'),
      };
      onToast(msgs[variables.action], 'success');
    },
    onError: () => onToast(t('admin.reports.toast_penalty_error'), 'error'),
  });

  const bulkMutation = useMutation({
    mutationFn: ({ ids, status }: { ids: string[]; status: string }) =>
      adminApi.bulkUpdateReports(ids, status),
    onSuccess: (_, variables) => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'reports'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'stats'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'trust-queue'] });
      setSelectedIds(new Set());
      setSelectedReportId(null);
      const msgKey =
        variables.status === 'RESOLVED'
          ? 'admin.reports.toast_bulk_resolved'
          : 'admin.reports.toast_bulk_dismissed';
      onToast(t(msgKey, { count: variables.ids.length }), 'success');
    },
    onError: () => onToast(t('admin.reports.toast_bulk_error'), 'error'),
  });

  const isFiltered =
    debouncedSearch.length > 0 ||
    Boolean(userId) ||
    mineOnly ||
    (statusFilter !== '' && statusFilter !== (userId ? '' : 'PENDING'));

  const clearFilters = () => {
    setSearch('');
    setStatusFilter(userId ? '' : 'PENDING');
    setMineOnly(false);
    setPage(1);
    setSelectedReportId(null);
    setSelectedIds(new Set());
    if (userId) clearUserFilter();
  };

  const toggleSelect = (id: string, e: React.SyntheticEvent) => {
    e.stopPropagation();
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === reports.length && reports.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(reports.map((r) => r.id)));
    }
  };

  const isUserOrMessageTarget = (type: string) =>
    type === 'USER' || type === 'MESSAGE';

  return (
    <div className="flex flex-col min-h-0 gap-4">
      <AdminPageHeader
        title={t('admin.reports.title')}
        subtitle={t('admin.reports.subtitle')}
      />

      <AdminFilterBar>
        <div className="flex-1 min-w-0">
          <SearchInput
            value={search}
            onChange={(v) => {
              setSearch(v);
              setPage(1);
            }}
            placeholder={t('admin.reports.search_placeholder')}
          />
        </div>
        <FilterDropdown
          label={t('admin.reports.filter_status')}
          value={statusFilter}
          onChange={(v) => {
            setStatusFilter(v);
            setPage(1);
            setSelectedReportId(null);
          }}
          options={[
            { value: '', label: t('admin.reports.status_all') },
            { value: 'PENDING', label: t('admin.reports.status_pending') },
            { value: 'REVIEWING', label: t('admin.reports.status_reviewing') },
            { value: 'RESOLVED', label: t('admin.reports.status_resolved') },
            { value: 'REJECTED', label: t('admin.reports.status_rejected') },
          ]}
        />
        {userId && (
          <AdminUserFilterChip username={username} onClear={clearUserFilter} />
        )}
        <button
          type="button"
          onClick={() => {
            setMineOnly((v) => !v);
            setPage(1);
          }}
          aria-pressed={mineOnly}
          // The look of the view buttons: it is on or off, not a field.
          className={`px-4 min-h-11 sm:min-h-9 text-xs font-semibold rounded-full border whitespace-nowrap transition-all ${
            mineOnly
              ? 'bg-brand-primary/20 text-white border-brand-primary/40'
              : 'bg-white/5 text-white/60 border-white/10 hover:text-white/80 hover:bg-white/10'
          }`}
        >
          {t('admin.reports.filter_mine')}
        </button>
      </AdminFilterBar>

      <AnimatePresence>
        {selectedIds.size > 0 && (
          <motion.div
            initial={{ opacity: 0, height: 0, marginBottom: 0 }}
            animate={{ opacity: 1, height: 'auto', marginBottom: 16 }}
            exit={{ opacity: 0, height: 0, marginBottom: 0 }}
            className="flex flex-wrap items-center gap-2 px-3 py-2 border border-white/5 bg-white/2 rounded-lg shrink-0"
          >
            <span className="px-2 sm:px-3 text-sm font-semibold text-white">
              {t('admin.shared.selected_count', { count: selectedIds.size })}
            </span>
            <ActionButton
              onClick={() =>
                bulkMutation.mutate({
                  ids: Array.from(selectedIds),
                  status: 'REJECTED',
                })
              }
              label={t('admin.reports.bulk_ignore')}
              variant="ghost"
              icon={X}
              disabled={bulkMutation.isPending}
            />
            <ActionButton
              onClick={() =>
                bulkMutation.mutate({
                  ids: Array.from(selectedIds),
                  status: 'RESOLVED',
                })
              }
              label={t('admin.reports.bulk_resolve')}
              variant="success"
              icon={Check}
              disabled={bulkMutation.isPending}
            />
          </motion.div>
        )}
      </AnimatePresence>

      <AdminSplitView
        hasSelection={!!selectedReportId}
        onBack={() => setSelectedReportId(null)}
        onClearSelection={() => setSelectedReportId(null)}
        listAriaLabel={t('admin.reports.list_title')}
        list={
          <div className="flex flex-col h-full min-h-0">
            {reports.length > 0 && (
              <div className="p-3 border-b border-white/5 shrink-0 flex items-center gap-3">
                <input
                  type="checkbox"
                  className="rounded border-white/20 bg-white/5 text-brand-primary-text focus:ring-brand-primary/50"
                  checked={
                    selectedIds.size === reports.length && reports.length > 0
                  }
                  onChange={toggleSelectAll}
                  aria-label={t('admin.shared.select_all')}
                />
                <h3 className="font-semibold text-white text-sm">
                  {t('admin.shared.select_all')}
                </h3>
              </div>
            )}
            <div className="flex-1 overflow-y-auto space-y-2 pb-2">
              {isLoading ? (
                <AdminListSkeleton rows={5} />
              ) : reports.length === 0 ? (
                <AdminEmptyState
                  icon={Check}
                  title={
                    isFiltered
                      ? t('admin.reports.empty_filtered_title')
                      : t('admin.reports.empty_title')
                  }
                  description={
                    isFiltered
                      ? t('admin.reports.empty_filtered_description')
                      : t('admin.reports.empty_description')
                  }
                  action={
                    isFiltered ? (
                      <Button
                        onClick={clearFilters}
                        variant="secondary"
                        className="min-h-11"
                      >
                        {t('admin.shared.clear_filters')}
                      </Button>
                    ) : undefined
                  }
                  compact
                />
              ) : (
                reports.map((report) => {
                  const assignee =
                    report.assignedAdmin?.displayName ||
                    report.assignedAdmin?.email ||
                    (report.assignedAdminId
                      ? report.assignedAdminId.slice(0, 8)
                      : null);
                  return (
                    <AdminListRow
                      key={report.id}
                      onClick={() => setSelectedReportId(report.id)}
                      selected={selectedReportId === report.id}
                      title={`@${report.targetContent?.author || t('admin.shared.unknown')}`}
                      subtitle={
                        <span className="flex flex-col gap-0.5">
                          <span>{targetName(report.targetType)}</span>
                          {assignee && (
                            <span className="text-[11px] text-brand-primary-text/80">
                              {t('admin.reports.assigned_to', {
                                username: assignee,
                              })}
                            </span>
                          )}
                        </span>
                      }
                      badge={
                        <span className="text-xs font-semibold uppercase tracking-wide text-red-400 bg-red-400/10 px-1.5 py-0.5 rounded">
                          {t(`admin.reports.reasons.${report.reason}`, {
                            defaultValue: report.reason,
                          })}
                        </span>
                      }
                      meta={
                        <span className="flex flex-col items-end gap-0.5">
                          <span>
                            {formatWaiting(report.createdAt, i18n.language, t)}
                          </span>
                          {report.resolvedAt && (
                            <span className="text-[11px] text-white/50">
                              {t('admin.reports.resolved_at', {
                                date: formatDay(
                                  report.resolvedAt,
                                  i18n.language,
                                ),
                              })}
                            </span>
                          )}
                        </span>
                      }
                      avatar={
                        <div className="flex items-start gap-2">
                          <input
                            type="checkbox"
                            className="mt-1 rounded border-white/20 bg-white/5 text-brand-primary-text focus:ring-brand-primary/50"
                            checked={selectedIds.has(report.id)}
                            onChange={(e) => toggleSelect(report.id, e)}
                            onClick={(e) => e.stopPropagation()}
                            aria-label={t('admin.reports.select_report', {
                              author:
                                report.targetContent?.author ||
                                t('admin.shared.unknown'),
                            })}
                          />
                          <MediaThumb
                            src={report.targetContent?.thumbnail}
                            shape={reportThumbShape(report)}
                            fallback={<Ghost size={16} />}
                          />
                        </div>
                      }
                    />
                  );
                })
              )}
            </div>

            <div className="shrink-0">
              <Pagination meta={data?.meta} onPageChange={setPage} />
            </div>
          </div>
        }
        detail={
          <AnimatePresence mode="wait">
            {selectedReport ? (
              <motion.div
                key={selectedReport.id}
                initial={{ opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.98 }}
                transition={{ duration: 0.15 }}
                className="flex flex-col h-full"
              >
                {/* Header Action Bar */}
                <div className="p-4 border-b border-white/5 flex flex-col gap-3 shrink-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-base sm:text-lg font-semibold text-white break-words">
                        {selectedReport.targetContent?.author
                          ? `@${selectedReport.targetContent.author} · ${targetName(selectedReport.targetType)}`
                          : t('admin.reports.detail_title')}
                      </h3>
                      {(originalAddress(selectedReport) ||
                        selectedReport.targetType === 'USER') && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {originalAddress(selectedReport) && (
                            <button
                              type="button"
                              onClick={() => {
                                const address = originalAddress(selectedReport);
                                if (address)
                                  window.open(
                                    address,
                                    '_blank',
                                    'noopener,noreferrer',
                                  );
                              }}
                              className="inline-flex items-center justify-center min-h-11 px-4 rounded-xl text-sm font-semibold text-white border border-white/12 hover:bg-white/6 transition-colors"
                            >
                              {t('admin.reports.view_original')}
                            </button>
                          )}
                          {selectedReport.targetType === 'USER' && (
                            <button
                              type="button"
                              onClick={() =>
                                navigate(
                                  adminTabPath(
                                    'users',
                                    `?userId=${encodeURIComponent(selectedReport.targetId)}`,
                                  ),
                                )
                              }
                              className="inline-flex items-center justify-center min-h-11 px-4 rounded-xl text-sm font-semibold text-white border border-white/12 hover:bg-white/6 transition-colors"
                            >
                              {t('admin.reports.open_user')}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  {selectedReport.status === 'PENDING' && (
                    <div className="flex flex-wrap gap-1.5">
                      <Button
                        onClick={() => claimMutation.mutate(selectedReport.id)}
                        isLoading={claimMutation.isPending}
                        className="bg-brand-primary/20 text-brand-primary-text hover:bg-brand-primary/30 border border-brand-primary/40 text-xs sm:text-sm font-semibold min-h-11 px-2 sm:px-4"
                      >
                        <Hand size={16} className="mr-1 sm:mr-2 shrink-0" />
                        <span className="truncate">
                          {t('admin.reports.claim')}
                        </span>
                      </Button>
                    </div>
                  )}
                  {selectedReport.status === 'REVIEWING' &&
                    selectedReport.assignedAdminId === adminId && (
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          onClick={() =>
                            unclaimMutation.mutate(selectedReport.id)
                          }
                          isLoading={unclaimMutation.isPending}
                          variant="secondary"
                          className="text-xs sm:text-sm font-semibold border-white/10 min-h-11 px-2 sm:px-4"
                        >
                          <UserMinus
                            size={16}
                            className="mr-1 sm:mr-2 shrink-0"
                          />
                          <span className="truncate">
                            {t('admin.reports.unclaim')}
                          </span>
                        </Button>
                      </div>
                    )}
                  {selectedReport.status === 'REVIEWING' &&
                    selectedReport.assignedAdminId &&
                    selectedReport.assignedAdminId !== adminId &&
                    adminId && (
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          onClick={() =>
                            reassignMutation.mutate({
                              id: selectedReport.id,
                              toAdminId: adminId,
                            })
                          }
                          isLoading={reassignMutation.isPending}
                          variant="secondary"
                          className="text-xs sm:text-sm font-semibold border-brand-primary/30 min-h-11 px-2 sm:px-4"
                        >
                          <Hand size={16} className="mr-1 sm:mr-2 shrink-0" />
                          <span className="truncate">
                            {t('admin.reports.take_over')}
                          </span>
                        </Button>
                      </div>
                    )}
                  {(selectedReport.status === 'PENDING' ||
                    selectedReport.status === 'REVIEWING') && (
                    <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-row sm:flex-wrap">
                      {selectedReport.targetType === 'USER' &&
                      selectedReport.details?.includes('[URGENT]') ? (
                        <>
                          <Button
                            onClick={() =>
                              penaltyMutation.mutate({
                                id: selectedReport.id,
                                action: 'IGNORE',
                              })
                            }
                            isLoading={penaltyMutation.isPending}
                            variant="secondary"
                            className="text-xs sm:text-sm font-semibold border-white/5 min-h-11 px-2 sm:px-4"
                          >
                            <X size={16} className="mr-1 sm:mr-2 shrink-0" />{' '}
                            <span className="truncate">
                              {t('admin.reports.ignore')}
                            </span>
                          </Button>
                          <Button
                            onClick={() =>
                              penaltyMutation.mutate({
                                id: selectedReport.id,
                                action: 'STRIKE',
                              })
                            }
                            isLoading={penaltyMutation.isPending}
                            className="bg-yellow-500/20 text-yellow-500 hover:bg-yellow-500/30 border border-yellow-500/50 text-xs sm:text-sm font-semibold min-h-11 px-2 sm:px-4"
                          >
                            <Gavel
                              size={16}
                              className="mr-1 sm:mr-2 shrink-0"
                            />{' '}
                            <span className="truncate">
                              {t('admin.reports.strike')}
                            </span>
                          </Button>
                          <Button
                            onClick={() =>
                              setConfirmModal({
                                isOpen: true,
                                title: t('admin.reports.confirm_ban_title'),
                                message: t('admin.reports.confirm_ban_message'),
                                onConfirm: () => {
                                  penaltyMutation.mutate({
                                    id: selectedReport.id,
                                    action: 'BAN',
                                  });
                                  setConfirmModal((prev) => ({
                                    ...prev,
                                    isOpen: false,
                                  }));
                                },
                              })
                            }
                            isLoading={penaltyMutation.isPending}
                            variant="danger"
                            className="text-xs sm:text-sm font-semibold border-red-500/30 min-h-11 px-2 sm:px-4"
                          >
                            <AlertOctagon
                              size={16}
                              className="mr-1 sm:mr-2 shrink-0"
                            />{' '}
                            <span className="truncate">
                              {t('admin.reports.ban')}
                            </span>
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button
                            onClick={() =>
                              updateMutation.mutate({
                                id: selectedReport.id,
                                status: 'REJECTED',
                                internalNotes: internalNotes || undefined,
                              })
                            }
                            isLoading={updateMutation.isPending}
                            variant="secondary"
                            className="text-xs sm:text-sm font-semibold border-white/5 min-h-11 px-2 sm:px-4"
                          >
                            <X size={16} className="mr-1 sm:mr-2 shrink-0" />{' '}
                            <span className="truncate">
                              {t('admin.reports.ignore')}
                            </span>
                          </Button>
                          <Button
                            onClick={() =>
                              setConfirmModal({
                                isOpen: true,
                                title: t('admin.reports.confirm_delete_title'),
                                message: t(
                                  'admin.reports.confirm_delete_message',
                                ),
                                onConfirm: () => {
                                  const deleteFn =
                                    selectedReport.targetType.toUpperCase() ===
                                    'POST'
                                      ? adminApi.deletePost
                                      : selectedReport.targetType.toUpperCase() ===
                                          'STORY'
                                        ? adminApi.deleteStory
                                        : adminApi.deleteComment;
                                  deleteFn(selectedReport.targetId)
                                    .then(() => {
                                      updateMutation.mutate({
                                        id: selectedReport.id,
                                        status: 'RESOLVED',
                                        internalNotes:
                                          internalNotes || undefined,
                                      });
                                      onToast(
                                        t(
                                          'admin.reports.toast_content_deleted',
                                        ),
                                        'success',
                                      );
                                    })
                                    .catch(() =>
                                      onToast(
                                        t('admin.reports.toast_delete_error'),
                                        'error',
                                      ),
                                    );
                                  setConfirmModal((prev) => ({
                                    ...prev,
                                    isOpen: false,
                                  }));
                                },
                              })
                            }
                            isLoading={updateMutation.isPending}
                            variant="danger"
                            className="text-xs sm:text-sm font-semibold border-red-500/30 min-h-11 px-2 sm:px-4"
                          >
                            <Trash2
                              size={16}
                              className="mr-1 sm:mr-2 shrink-0"
                            />{' '}
                            <span className="truncate">
                              {t('admin.reports.delete_content')}
                            </span>
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto custom-scrollbar p-2.5 sm:p-3 flex flex-col lg:flex-row gap-3 sm:gap-4">
                  <div className="w-full lg:w-1/2 flex flex-col gap-4">
                    {isUserOrMessageTarget(selectedReport.targetType) ? (
                      <div className="flex flex-col gap-4 min-h-50">
                        {selectedReport.targetContent?.thumbnail && (
                          <div className="w-16 h-16 rounded-full overflow-hidden mx-auto">
                            <img
                              src={selectedReport.targetContent.thumbnail}
                              alt=""
                              className="w-full h-full object-cover"
                            />
                          </div>
                        )}
                        <div className="text-center space-y-1">
                          <p className="text-[11px] font-semibold text-white/50 uppercase tracking-wide">
                            {selectedReport.targetType === 'USER'
                              ? t('admin.reports.target_user')
                              : t('admin.reports.target_message')}
                          </p>
                          {selectedReport.targetContent?.author && (
                            <p className="text-brand-primary-text font-semibold">
                              @{selectedReport.targetContent.author}
                            </p>
                          )}
                        </div>
                        {selectedReport.targetContent?.text && (
                          <p className="text-sm text-white/70 whitespace-pre-wrap leading-relaxed">
                            {selectedReport.targetContent.text}
                          </p>
                        )}
                      </div>
                    ) : (
                      <>
                        <div className="bg-black/40 rounded-lg flex-1 min-h-60 sm:min-h-70 flex items-center justify-center overflow-hidden">
                          {selectedReport.targetContent?.thumbnail ? (
                            <img
                              src={selectedReport.targetContent.thumbnail}
                              className="w-full h-full object-contain max-h-[min(60vh,28rem)]"
                              alt={t('common.alt.reported')}
                            />
                          ) : (
                            <div className="text-white/50 flex flex-col items-center">
                              <Ghost size={48} className="mb-4" />
                              <p className="text-sm font-semibold">
                                {t('admin.reports.no_preview')}
                              </p>
                            </div>
                          )}
                        </div>
                        {selectedReport.targetContent?.text && (
                          <p className="text-sm text-white/70 italic whitespace-pre-wrap leading-relaxed">
                            &ldquo;{selectedReport.targetContent.text}&rdquo;
                          </p>
                        )}
                      </>
                    )}
                  </div>

                  <div className="w-full lg:w-1/2">
                    <dl className="text-sm">
                      <div className="flex items-start justify-between gap-3 py-2.5 border-b border-white/5">
                        <dt className="text-xs font-medium text-white/50 shrink-0 pt-0.5">
                          {t('admin.reports.reason_label')}
                        </dt>
                        <dd className="text-red-400 font-semibold text-right">
                          {t(`admin.reports.reasons.${selectedReport.reason}`, {
                            defaultValue: selectedReport.reason,
                          })}
                        </dd>
                      </div>
                      <div className="flex items-start justify-between gap-3 py-2.5 border-b border-white/5">
                        <dt className="text-xs font-medium text-white/50 shrink-0 pt-0.5">
                          {t('admin.reports.reported_by_label')}
                        </dt>
                        <dd className="text-white font-semibold text-right">
                          {/* No reporter: CircleSfera filed it itself. */}
                          {!selectedReport.reporter ? (
                            <span className="inline-flex items-center gap-1.5 text-brand-primary-text">
                              <Bot size={14} /> {t('admin.reports.ai_reporter')}
                            </span>
                          ) : (
                            <>
                              @
                              {selectedReport.reporter?.profile?.username ||
                                t('admin.shared.anonymous')}
                            </>
                          )}
                        </dd>
                      </div>
                      {selectedReport.details && (
                        <div className="py-2.5 border-b border-white/5">
                          <dt className="text-xs font-medium text-white/50 mb-1.5">
                            {t('admin.reports.details_label')}
                          </dt>
                          <dd className="text-sm text-white/70 whitespace-pre-wrap">
                            {selectedReport.details.replace(
                              '[AI Automated Flag]: ',
                              '',
                            )}
                          </dd>
                        </div>
                      )}
                      {selectedReport.rightsHolder && (
                        <div className="py-2.5 border-b border-white/5">
                          <dt className="text-xs font-medium text-white/50 mb-1.5">
                            {t('admin.reports.ip.rights_holder')}
                          </dt>
                          <dd className="text-sm text-white/70 whitespace-pre-wrap">
                            {selectedReport.rightsHolder}
                          </dd>
                        </div>
                      )}
                      {selectedReport.workConcerned && (
                        <div className="py-2.5 border-b border-white/5">
                          <dt className="text-xs font-medium text-white/50 mb-1.5">
                            {t('admin.reports.ip.work')}
                          </dt>
                          <dd className="text-sm text-white/70 whitespace-pre-wrap">
                            {selectedReport.workConcerned}
                          </dd>
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-3 py-2.5 border-b border-white/5">
                        <dt className="text-xs font-medium text-white/50">
                          {t('admin.reports.status_label')}
                        </dt>
                        <dd>
                          <StatusBadge
                            status={
                              selectedReport.status === 'REJECTED'
                                ? 'dismissed'
                                : selectedReport.status === 'REVIEWING'
                                  ? 'valid'
                                  : selectedReport.status
                            }
                            label={t(
                              `admin.reports.badge.${selectedReport.status}`,
                              { defaultValue: selectedReport.status },
                            )}
                          />
                        </dd>
                      </div>
                      {(selectedReport.assignedAdmin?.displayName ||
                        selectedReport.assignedAdmin?.email ||
                        selectedReport.assignedAdminId) && (
                        <div className="flex items-start justify-between gap-3 py-2.5 border-b border-white/5">
                          <dt className="text-xs font-medium text-white/50 shrink-0 pt-0.5">
                            {t('admin.reports.assigned_label')}
                          </dt>
                          <dd className="text-white font-semibold text-right">
                            {selectedReport.assignedAdmin?.displayName ||
                              selectedReport.assignedAdmin?.email ||
                              selectedReport.assignedAdminId?.slice(0, 8)}
                          </dd>
                        </div>
                      )}
                      {selectedReport.resolvedAt && (
                        <div className="flex items-start justify-between gap-3 py-2.5 border-b border-white/5">
                          <dt className="text-xs font-medium text-white/50 shrink-0 pt-0.5">
                            {t('admin.reports.resolved_label')}
                          </dt>
                          <dd className="text-white/70 text-right">
                            {formatDateTime(
                              selectedReport.resolvedAt,
                              i18n.language,
                            )}
                          </dd>
                        </div>
                      )}
                      <div className="flex items-start justify-between gap-3 py-2.5 border-b border-white/5">
                        <dt className="text-xs font-medium text-white/50 shrink-0 pt-0.5">
                          {t('admin.reports.reference_label')}
                        </dt>
                        <dd className="text-xs text-white/60 text-right break-all">
                          {selectedReport.id}
                        </dd>
                      </div>
                      <div className="py-2.5">
                        <dt className="text-xs font-medium text-white/50 mb-1.5">
                          {t('admin.reports.internal_notes_label')}
                        </dt>
                        <dd>
                          <textarea
                            value={internalNotes}
                            onChange={(e) => setInternalNotes(e.target.value)}
                            aria-label={t('admin.reports.internal_notes_label')}
                            rows={4}
                            placeholder={t(
                              'admin.reports.internal_notes_placeholder',
                            )}
                            className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white/80 placeholder:text-white/50 focus:outline-none focus:ring-1 focus:ring-brand-primary/50 resize-y min-h-20"
                          />
                          <Button
                            onClick={() =>
                              updateMutation.mutate({
                                id: selectedReport.id,
                                status: selectedReport.status,
                                internalNotes,
                                keepSelection: true,
                              })
                            }
                            isLoading={updateMutation.isPending}
                            variant="secondary"
                            className="mt-2 text-xs font-semibold border-white/10 min-h-11 px-3"
                          >
                            {t('admin.reports.save_notes')}
                          </Button>
                        </dd>
                      </div>
                    </dl>
                  </div>
                </div>
              </motion.div>
            ) : (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="flex-1 flex items-start justify-center pt-6 px-2"
              >
                <AdminEmptyState
                  icon={Check}
                  title={t('admin.reports.detail_empty_title')}
                  description={t('admin.reports.detail_empty_description')}
                />
              </motion.div>
            )}
          </AnimatePresence>
        }
      />

      <ConfirmModal
        isOpen={confirmModal.isOpen}
        onClose={() => setConfirmModal((prev) => ({ ...prev, isOpen: false }))}
        onConfirm={confirmModal.onConfirm}
        title={confirmModal.title}
        message={confirmModal.message}
        confirmText={t('admin.shared.confirm')}
        cancelText={t('admin.shared.cancel')}
        isDestructive={true}
      />
    </div>
  );
}
