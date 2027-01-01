import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Save, UserCheck } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import type { WaitlistEntry } from '../../services/admin.service';
import { adminApi } from '../../services/admin.service';
import { useAdminAuthStore } from '../../stores/adminAuthStore';
import type { PaginatedResponse } from '../../types';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { formatDay } from '../../utils/format';
import { queryKeys } from '../../utils/queryKeys';
import ConfirmModal from '../modals/ConfirmModal';
import { Button, Input, Select } from '../ui';
import { BUTTON_PAIR } from '../ui/buttonWidth';
import { AdminEmptyState } from './AdminEmptyState';
import { AdminFilterBar } from './AdminFilterBar';
import { AdminListRow } from './AdminList';
import { AdminPageHeader } from './AdminPageHeader';
import { AdminListSkeleton } from './AdminSkeletons';
import { AdminSplitView } from './AdminSplitView';
import { Pagination, SearchInput, StatusBadge } from './AdminTable';
import { adminToast } from './adminToast';
import { usePageInRange } from './usePageInRange';
import WaitlistOpening from './WaitlistOpening';

export default function WaitlistTab() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  // Writing to many people at once is a permission of its own.
  const canTell = useAdminAuthStore((s) => s.hasPermission('system'));
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [createEmail, setCreateEmail] = useState('');
  const [createName, setCreateName] = useState('');
  const debouncedSearch = useDebouncedValue(search, 400);

  const { data, isLoading, isFetching } = useQuery<
    PaginatedResponse<WaitlistEntry>
  >({
    queryKey: queryKeys.admin('waitlist', page, debouncedSearch),
    queryFn: () =>
      adminApi
        .getWaitlist(page, 10, debouncedSearch || undefined)
        .then((res) => res.data as PaginatedResponse<WaitlistEntry>),
  });
  usePageInRange(page, isFetching ? undefined : data?.meta, setPage);

  const entries = data?.data ?? [];
  const selectedEntry =
    entries.find((entry) => entry.id === selectedId) ?? null;

  const createMutation = useMutation({
    mutationFn: () =>
      adminApi.createWaitlist({
        email: createEmail.trim(),
        name: createName.trim() || undefined,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.admin('waitlist') });
      setShowCreate(false);
      setCreateEmail('');
      setCreateName('');
      adminToast(t('admin.waitlist.toast_added'), 'success');
    },
    onError: (err) =>
      adminToast(
        apiErrorMessage(err, t, 'admin.waitlist.toast_add_error'),
        'error',
      ),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<WaitlistEntry> }) =>
      adminApi.updateWaitlist(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.admin('waitlist') });
      setSelectedId(null);
      adminToast(t('admin.waitlist.toast_saved'), 'success');
    },
    onError: (err) =>
      adminToast(
        apiErrorMessage(err, t, 'admin.waitlist.toast_save_error'),
        'error',
      ),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => adminApi.deleteWaitlist(id),
    onSuccess: (_data, id) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.admin('waitlist') });
      if (selectedId === id) setSelectedId(null);
      adminToast(t('admin.waitlist.toast_deleted'), 'success');
    },
    onError: (err) =>
      adminToast(
        apiErrorMessage(err, t, 'admin.waitlist.toast_delete_error'),
        'error',
      ),
  });

  const handleDelete = (id: string) => {
    setConfirmDeleteId(id);
  };

  return (
    <div className="space-y-2.5">
      <AdminPageHeader
        title={t('admin.waitlist.title')}
        subtitle={t('admin.waitlist.subtitle')}
        actions={
          <div className="flex items-center justify-between gap-3">
            <div className="text-xs text-white/60">
              {t('admin.waitlist.total_count', {
                count: data?.meta.total || 0,
              })}
            </div>
            <Button onClick={() => setShowCreate(true)}>
              {t('admin.waitlist.action_add')}
            </Button>
          </div>
        }
      />

      {canTell && <WaitlistOpening />}

      <AdminFilterBar>
        <div className="flex-1 min-w-0">
          <SearchInput
            value={search}
            onChange={(v) => {
              setSearch(v);
              setPage(1);
            }}
            placeholder={t('admin.waitlist.search_placeholder')}
          />
        </div>
      </AdminFilterBar>

      <AdminSplitView
        hasSelection={!!selectedEntry}
        onBack={() => setSelectedId(null)}
        onClearSelection={() => setSelectedId(null)}
        listAriaLabel={t('admin.waitlist.title')}
        list={
          <div className="flex flex-col h-full min-h-0">
            <div className="flex-1 overflow-y-auto space-y-2 pb-2">
              {isLoading ? (
                <AdminListSkeleton rows={6} />
              ) : entries.length === 0 ? (
                <AdminEmptyState
                  icon={UserCheck}
                  title={t('admin.waitlist.empty_title')}
                  description={t('admin.waitlist.empty_description')}
                  compact
                />
              ) : (
                entries.map((entry) => (
                  <AdminListRow
                    key={entry.id}
                    onClick={() => setSelectedId(entry.id)}
                    selected={selectedId === entry.id}
                    title={entry.name || t('admin.waitlist.no_name')}
                    subtitle={entry.email}
                    badge={<StatusBadge status={entry.status} />}
                    meta={
                      entry.toldOpenAt
                        ? t('admin.waitlist.told_on', {
                            date: formatDay(entry.toldOpenAt, i18n.language),
                          })
                        : formatDay(entry.createdAt, i18n.language)
                    }
                    secondaryActions={[
                      {
                        label: t('admin.waitlist.action_delete'),
                        variant: 'danger',
                        onClick: () => handleDelete(entry.id),
                      },
                    ]}
                  />
                ))
              )}
            </div>
            <div className="shrink-0">
              <Pagination meta={data?.meta} onPageChange={setPage} />
            </div>
          </div>
        }
        detail={
          selectedEntry ? (
            <div className="space-y-2.5 sm:space-y-3 px-1">
              <div>
                <h3 className="text-base font-semibold text-white">
                  {t('admin.waitlist.drawer_title')}
                </h3>
              </div>
              <form
                key={selectedEntry.id}
                onSubmit={(e) => {
                  e.preventDefault();
                  const formData = new FormData(e.currentTarget);
                  updateMutation.mutate({
                    id: selectedEntry.id,
                    data: {
                      name: formData.get('name') as string,
                      email: formData.get('email') as string,
                      status: formData.get('status') as WaitlistEntry['status'],
                    },
                  });
                }}
                className="space-y-2.5"
              >
                <div className="space-y-1.5">
                  <label
                    htmlFor="waitlist-name"
                    className="text-xs font-semibold text-white/60 ml-1"
                  >
                    {t('admin.waitlist.label_name')}
                  </label>
                  <Input
                    id="waitlist-name"
                    name="name"
                    type="text"
                    defaultValue={selectedEntry.name || ''}
                    required
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="waitlist-email"
                    className="text-xs font-semibold text-white/60 ml-1"
                  >
                    {t('admin.waitlist.label_email')}
                  </label>
                  <Input
                    id="waitlist-email"
                    name="email"
                    type="email"
                    defaultValue={selectedEntry.email}
                    required
                    autoComplete="email"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="waitlist-status"
                    className="text-xs font-semibold text-white/60 ml-1"
                  >
                    {t('admin.waitlist.label_status')}
                  </label>
                  <Select
                    id="waitlist-status"
                    name="status"
                    defaultValue={selectedEntry.status}
                  >
                    <option value="VALID" className="bg-surface-raised">
                      {t('admin.shared.status.valid')}
                    </option>
                    <option value="REGISTERED" className="bg-surface-raised">
                      {t('admin.shared.status.registered')}
                    </option>
                  </Select>
                </div>

                <div className={`pt-4 ${BUTTON_PAIR}`}>
                  <Button
                    type="button"
                    onClick={() => setSelectedId(null)}
                    variant="secondary"
                    className="bg-white/5 border-transparent text-white/80"
                  >
                    {t('admin.shared.cancel')}
                  </Button>
                  <Button
                    type="submit"
                    isLoading={updateMutation.isPending}
                    variant="primary"
                    className="shadow-lg shadow-brand-primary/20"
                  >
                    <Save size={18} className="mr-2" />{' '}
                    {t('admin.waitlist.save')}
                  </Button>
                </div>
              </form>
            </div>
          ) : null
        }
      />

      <ConfirmModal
        isOpen={showCreate}
        onClose={() => setShowCreate(false)}
        onConfirm={() => {
          if (!createEmail.trim()) return;
          createMutation.mutate();
        }}
        title={t('admin.waitlist.create_title')}
        message={t('admin.waitlist.create_message')}
        confirmText={t('admin.waitlist.action_add')}
        cancelText={t('admin.shared.cancel')}
        isLoading={createMutation.isPending}
      >
        <div className="space-y-3 mt-3">
          <Input
            type="email"
            value={createEmail}
            onChange={(e) => setCreateEmail(e.target.value)}
            placeholder={t('admin.waitlist.email_placeholder')}
            aria-label={t('admin.waitlist.label_email')}
          />
          <Input
            value={createName}
            onChange={(e) => setCreateName(e.target.value)}
            placeholder={t('admin.waitlist.name_placeholder')}
            aria-label={t('admin.waitlist.label_name')}
          />
        </div>
      </ConfirmModal>

      <ConfirmModal
        isOpen={confirmDeleteId !== null}
        onClose={() => setConfirmDeleteId(null)}
        onConfirm={() => {
          if (confirmDeleteId) {
            deleteMutation.mutate(confirmDeleteId);
          }
          setConfirmDeleteId(null);
        }}
        title={t('admin.waitlist.confirm_delete_title')}
        message={t('admin.waitlist.confirm_delete_message')}
        confirmText={t('admin.waitlist.confirm_delete')}
        cancelText={t('admin.shared.cancel')}
        isDestructive={true}
      />
    </div>
  );
}
