import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Copy,
  Eye,
  KeyRound,
  LockOpen,
  Mail,
  Plus,
  Shield,
  ShieldCheck,
  ShieldOff,
  UserCog,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import {
  type AdminOperator,
  type AdminOperatorRoleOption,
  adminApi,
} from '../../services/admin.service';
import { adminAuthApi } from '../../services/admin-auth.service';
import type { PaginatedResponse } from '../../types';
import {
  apiErrorBody,
  apiErrorMessage,
  apiErrorStatus,
} from '../../utils/apiErrorMessage';
import { formatDay } from '../../utils/format';
import { queryKeys } from '../../utils/queryKeys';
import { Button, Input } from '../ui';
import { BUTTON_GROUP } from '../ui/buttonWidth';
import { AdminEmptyState } from './AdminEmptyState';
import { AdminFilterBar } from './AdminFilterBar';
import { AdminListRow } from './AdminList';
import { AdminPageHeader } from './AdminPageHeader';
import { AdminListSkeleton } from './AdminSkeletons';
import { AdminSplitView } from './AdminSplitView';
import { Pagination, SearchInput, StatusBadge } from './AdminTable';
import {
  accessEndOf,
  isReviewerRoleSet,
  reviewerAccessDays,
  switchRole,
  toDateField,
} from './operatorAccess';
import { usePageInRange } from './usePageInRange';

interface Props {
  onToast: (msg: string, type: 'success' | 'error') => void;
}

function isStepUpRequired(err: unknown): boolean {
  const body = apiErrorBody(err) as
    | { message?: string; code?: string; errorCode?: string }
    | undefined;
  return (
    apiErrorStatus(err) === 401 &&
    [body?.code, body?.errorCode, body?.message].includes(
      'ADMIN_STEP_UP_REQUIRED',
    )
  );
}

// The code was not accepted. Any other failure comes from the action that
// waited for it, and is not the code's fault.
class StepUpFailed extends Error {
  readonly reason: unknown;
  constructor(reason: unknown) {
    super('step-up failed');
    this.reason = reason;
  }
}

// Whether an operator has had access before (its own password, or a
// sign-in): its access is then recovered only with a code given in person,
// never with a link to its email.
function hadAccess(operator: {
  ownPassword?: boolean;
  lastLoginAt: string | null;
}): boolean {
  return !!operator.ownPassword || !!operator.lastLoginAt;
}

export default function RolesTab({ onToast }: Props) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();

  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearch = useDebouncedValue(searchQuery, 400);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<
    'ALL' | 'ACTIVE' | 'DISABLED'
  >('ALL');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [stepUpCode, setStepUpCode] = useState('');
  const [pendingAction, setPendingAction] = useState<
    (() => Promise<unknown>) | null
  >(null);

  const accessDays = useMemo(() => reviewerAccessDays(), []);
  const [createForm, setCreateForm] = useState({
    email: '',
    displayName: '',
    roleIds: ['arole_platform'] as string[],
    accessDay: accessDays.initial,
  });
  // A day typed for an operator's access end, kept with the operator it was
  // typed for: another operator shows their own.
  const [dayTyped, setDayTyped] = useState<{ id: string; day: string } | null>(
    null,
  );

  const { data: rolesCatalog } = useQuery({
    queryKey: queryKeys.admin('operator-roles'),
    queryFn: () => adminApi.getOperatorRoles().then((r) => r.data),
  });

  const { data, isLoading, isError, isFetching } = useQuery<
    PaginatedResponse<AdminOperator>
  >({
    queryKey: queryKeys.admin('operators', page, debouncedSearch, statusFilter),
    queryFn: () =>
      adminApi
        .getOperators(
          page,
          15,
          debouncedSearch || undefined,
          statusFilter === 'ALL' ? undefined : statusFilter,
        )
        .then((r) => r.data),
  });
  usePageInRange(page, isFetching ? undefined : data?.meta, setPage);

  const selected = useMemo(
    () => data?.data.find((o) => o.id === selectedId) ?? null,
    [data, selectedId],
  );

  // A set-up code is shown only right after it is created, for the operator
  // it was created for.
  const [issuedCode, setIssuedCode] = useState<{
    id: string;
    code: string;
    hours: number;
  } | null>(null);
  useEffect(() => {
    if (issuedCode && issuedCode.id !== selectedId) setIssuedCode(null);
  }, [issuedCode, selectedId]);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.admin('operators') });

  const runWithStepUp = async (action: () => Promise<unknown>) => {
    try {
      await action();
      setPendingAction(null);
      setStepUpCode('');
    } catch (err) {
      if (isStepUpRequired(err)) {
        setPendingAction(() => action);
        onToast(t('admin.operators.step_up_required'), 'error');
        return;
      }
      throw err;
    }
  };

  const stepUpMutation = useMutation({
    mutationFn: async () => {
      try {
        await adminAuthApi.stepUp({ totpCode: stepUpCode.trim() });
      } catch (err) {
        throw new StepUpFailed(err);
      }
      if (pendingAction) await pendingAction();
    },
    onSuccess: () => {
      setPendingAction(null);
      setStepUpCode('');
      void invalidate();
      onToast(t('admin.operators.step_up_ok'), 'success');
    },
    onError: (err) => {
      // The code was taken and cannot be used again: the change is over.
      if (!(err instanceof StepUpFailed)) {
        setPendingAction(null);
        setStepUpCode('');
      }
      onToast(
        err instanceof StepUpFailed
          ? apiErrorMessage(err.reason, t, 'admin.operators.step_up_failed', {
              signIn: true,
            })
          : apiErrorMessage(err, t),
        'error',
      );
    },
  });

  const createMutation = useMutation({
    mutationFn: () =>
      runWithStepUp(() =>
        adminApi
          .createOperator({
            email: createForm.email,
            displayName: createForm.displayName,
            roleIds: createForm.roleIds,
            // An external reviewer's access always ends; a member of staff's
            // is set later, if ever.
            ...(isReviewerRoleSet(createForm.roleIds)
              ? {
                  accessExpiresAt:
                    accessEndOf(createForm.accessDay) ?? undefined,
                }
              : {}),
          })
          .then(async (res) => {
            onToast(t('admin.operators.created'), 'success');
            setShowCreate(false);
            setCreateForm({
              email: '',
              displayName: '',
              roleIds: ['arole_platform'],
              accessDay: accessDays.initial,
            });
            await invalidate();
            setSelectedId(res.data.id);
          }),
      ),
    onError: (err: any) => {
      if (!isStepUpRequired(err)) {
        onToast(
          apiErrorMessage(err, t, 'admin.operators.create_error'),
          'error',
        );
      }
    },
  });

  const statusMutation = useMutation({
    mutationFn: (next: 'ACTIVE' | 'DISABLED') =>
      runWithStepUp(async () => {
        if (!selectedId) return;
        await adminApi.updateOperatorStatus(selectedId, next);
        onToast(
          next === 'DISABLED'
            ? t('admin.operators.disabled')
            : t('admin.operators.enabled'),
          'success',
        );
        await invalidate();
      }),
    onError: (err: any) => {
      if (!isStepUpRequired(err)) {
        onToast(
          apiErrorMessage(err, t, 'admin.operators.status_error'),
          'error',
        );
      }
    },
  });

  const rolesMutation = useMutation({
    mutationFn: (roleIds: string[]) =>
      runWithStepUp(async () => {
        if (!selectedId) return;
        await adminApi.replaceOperatorRoles(selectedId, roleIds);
        onToast(t('admin.operators.roles_updated'), 'success');
        await invalidate();
      }),
    onError: (err: any) => {
      if (!isStepUpRequired(err)) {
        onToast(
          apiErrorMessage(err, t, 'admin.operators.roles_error'),
          'error',
        );
      }
    },
  });

  const accessDay =
    dayTyped && dayTyped.id === selected?.id
      ? dayTyped.day
      : selected?.accessExpiresAt
        ? toDateField(new Date(selected.accessExpiresAt))
        : '';
  const setAccessDay = (day: string) => {
    if (selected) setDayTyped({ id: selected.id, day });
  };

  // Sets when the selected operator's access ends, or that it does not.
  const accessMutation = useMutation({
    mutationFn: (day: string | null) =>
      runWithStepUp(async () => {
        if (!selectedId) return;
        await adminApi.setOperatorAccessExpiry(
          selectedId,
          day ? accessEndOf(day) : null,
        );
        onToast(t('admin.operators.access_updated'), 'success');
        await invalidate();
      }),
    onError: (err: any) => {
      if (!isStepUpRequired(err)) {
        onToast(
          apiErrorMessage(err, t, 'admin.operators.access_error'),
          'error',
        );
      }
    },
  });

  const resetMfaMutation = useMutation({
    mutationFn: () =>
      runWithStepUp(async () => {
        if (!selectedId) return;
        await adminApi.resetOperatorMfa(selectedId);
        // The reset revokes any code handed out before: it is no longer shown.
        setIssuedCode((code) => (code?.id === selectedId ? null : code));
        // Someone who had access recovers it only with a code in person.
        onToast(
          t(
            selected && hadAccess(selected)
              ? 'admin.operators.mfa_reset_code'
              : 'admin.operators.mfa_reset',
          ),
          'success',
        );
        await invalidate();
      }),
    onError: (err: any) => {
      if (!isStepUpRequired(err)) {
        onToast(apiErrorMessage(err, t, 'admin.operators.mfa_error'), 'error');
      }
    },
  });

  const sendLinkMutation = useMutation({
    mutationFn: () =>
      runWithStepUp(async () => {
        if (!selectedId) return;
        await adminApi.sendOperatorEnrolmentLink(selectedId);
        setIssuedCode(null);
        onToast(t('admin.operators.link_sent'), 'success');
      }),
    onError: (err: any) => {
      if (!isStepUpRequired(err)) {
        onToast(
          apiErrorMessage(err, t, 'admin.operators.enrolment_error'),
          'error',
        );
      }
    },
  });

  const issueCodeMutation = useMutation({
    mutationFn: () =>
      runWithStepUp(async () => {
        if (!selectedId) return;
        const { data: issued } =
          await adminApi.issueOperatorEnrolmentCode(selectedId);
        setIssuedCode({
          id: selectedId,
          code: issued.code,
          hours: issued.expiresInHours,
        });
      }),
    onError: (err: any) => {
      if (!isStepUpRequired(err)) {
        onToast(
          apiErrorMessage(err, t, 'admin.operators.enrolment_error'),
          'error',
        );
      }
    },
  });

  const copyIssuedCode = async () => {
    if (!issuedCode) return;
    try {
      await navigator.clipboard.writeText(issuedCode.code);
      onToast(t('admin.operators.code_copied'), 'success');
    } catch {
      onToast(t('admin.operators.enrolment_error'), 'error');
    }
  };

  const unlockMutation = useMutation({
    mutationFn: () =>
      runWithStepUp(async () => {
        if (!selectedId) return;
        await adminApi.unlockOperator(selectedId);
        onToast(t('admin.operators.unlocked'), 'success');
        await invalidate();
      }),
    onError: (err: any) => {
      if (!isStepUpRequired(err)) {
        onToast(
          apiErrorMessage(err, t, 'admin.operators.unlock_error'),
          'error',
        );
      }
    },
  });

  return (
    <div className="space-y-2.5">
      <AdminPageHeader
        title={t('admin.operators.title')}
        subtitle={t('admin.operators.subtitle')}
        actions={
          <Button
            type="button"
            variant="primary"
            className="gap-2"
            onClick={() => setShowCreate(true)}
          >
            <Plus size={16} />
            {t('admin.operators.create')}
          </Button>
        }
      />

      <AdminFilterBar>
        <SearchInput
          value={searchQuery}
          onChange={(v) => {
            setSearchQuery(v);
            setPage(1);
          }}
          placeholder={t('admin.operators.search')}
        />
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value as typeof statusFilter);
            setPage(1);
          }}
          className="input-glass h-12 px-3 rounded-xl text-sm text-white bg-transparent border border-white/10"
          aria-label={t('admin.operators.filter_status')}
        >
          <option value="ALL" className="bg-surface-raised">
            {t('admin.operators.status_all')}
          </option>
          <option value="ACTIVE" className="bg-surface-raised">
            {t('admin.shared.status.active')}
          </option>
          <option value="DISABLED" className="bg-surface-raised">
            {t('admin.shared.status.disabled')}
          </option>
        </select>
      </AdminFilterBar>

      {pendingAction && (
        <div className="glass-panel rounded-lg p-2.5 sm:p-3 space-y-2.5">
          <p className="text-sm text-white/80">
            {t('admin.operators.step_up_hint')}
          </p>
          <div className="flex flex-col sm:flex-row gap-2">
            <Input
              value={stepUpCode}
              onChange={(e) =>
                setStepUpCode(e.target.value.replace(/\D/g, '').slice(0, 6))
              }
              placeholder="000000"
              className="font-mono tracking-widest text-center"
              maxLength={6}
            />
            <Button
              type="button"
              variant="primary"
              disabled={stepUpCode.length < 6 || stepUpMutation.isPending}
              isLoading={stepUpMutation.isPending}
              onClick={() => stepUpMutation.mutate()}
            >
              {t('admin.operators.confirm')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setPendingAction(null);
                setStepUpCode('');
              }}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      )}

      {showCreate && (
        <div className="glass-panel rounded-lg p-2.5 sm:p-3 space-y-2.5">
          <h3 className="text-sm font-bold text-white">
            {t('admin.operators.create')}
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              type="email"
              label={t('admin.operators.email_label')}
              value={createForm.email}
              onChange={(e) =>
                setCreateForm((f) => ({ ...f, email: e.target.value }))
              }
            />
            <Input
              label={t('admin.operators.display_name')}
              value={createForm.displayName}
              onChange={(e) =>
                setCreateForm((f) => ({ ...f, displayName: e.target.value }))
              }
            />
          </div>
          <p className="text-sm text-text-secondary">
            {t('admin.operators.create_hint')}
          </p>
          <RoleChecklist
            catalog={rolesCatalog || []}
            selected={createForm.roleIds}
            onChange={(roleIds) => setCreateForm((f) => ({ ...f, roleIds }))}
          />
          {isReviewerRoleSet(createForm.roleIds) && (
            <div className="space-y-1.5">
              <Input
                type="date"
                label={t('admin.operators.access_ends_label')}
                min={accessDays.min}
                max={accessDays.max}
                value={createForm.accessDay}
                onChange={(e) =>
                  setCreateForm((f) => ({ ...f, accessDay: e.target.value }))
                }
              />
              <p className="text-xs text-white/60 leading-relaxed">
                {t('admin.operators.reviewer_hint')}
              </p>
            </div>
          )}
          <div className="flex gap-2">
            <Button
              type="button"
              variant="primary"
              isLoading={createMutation.isPending}
              disabled={
                !createForm.email ||
                !createForm.displayName ||
                createForm.roleIds.length === 0 ||
                (isReviewerRoleSet(createForm.roleIds) &&
                  !accessEndOf(createForm.accessDay))
              }
              onClick={() => createMutation.mutate()}
            >
              {t('admin.operators.save')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setShowCreate(false)}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      )}

      {isError ? (
        <AdminEmptyState
          icon={ShieldOff}
          title={t('admin.operators.load_error')}
        />
      ) : (
        <AdminSplitView
          hasSelection={!!selected}
          onClearSelection={() => setSelectedId(null)}
          onBack={() => setSelectedId(null)}
          list={
            isLoading ? (
              <AdminListSkeleton rows={8} />
            ) : !data?.data.length ? (
              <AdminEmptyState
                icon={UserCog}
                title={t('admin.operators.empty')}
                compact
              />
            ) : (
              <div className="space-y-2">
                {data.data.map((op) => (
                  <AdminListRow
                    key={op.id}
                    selected={selectedId === op.id}
                    onClick={() => setSelectedId(op.id)}
                    title={op.displayName}
                    subtitle={op.email}
                    badge={<StatusBadge status={op.status.toLowerCase()} />}
                    meta={
                      <span className="text-xs text-white/60 truncate">
                        {op.roles
                          .map((r) =>
                            t(`admin.operators.role_names.${r.name}`, {
                              defaultValue: r.name,
                            }),
                          )
                          .join(', ')}
                      </span>
                    }
                    avatar={
                      <div className="w-9 h-9 rounded-xl bg-brand-primary/15 border border-brand-primary/25 flex items-center justify-center">
                        <Shield size={16} className="text-brand-primary-text" />
                      </div>
                    }
                  />
                ))}
                <Pagination meta={data.meta} onPageChange={(p) => setPage(p)} />
              </div>
            )
          }
          detail={
            selected ? (
              // One box, the pane: the parts of the record are sections under a
              // thin line, not boxes of their own.
              <div className="divide-y divide-white/5">
                <div className="pb-4 space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-lg font-bold text-white">
                        {selected.displayName}
                      </h3>
                      <p className="text-sm text-white/60">{selected.email}</p>
                      <p className="text-xs text-white/60">
                        {t('admin.operators.reference', {
                          reference: selected.id.slice(0, 8),
                        })}
                      </p>
                    </div>
                    <StatusBadge status={selected.status.toLowerCase()} />
                  </div>
                  {selected.externalReviewer && (
                    <p className="text-xs text-white/60 flex items-center gap-1.5">
                      <Eye size={14} className="text-brand-primary-text" />
                      {t('admin.operators.reviewer_read_only')}
                    </p>
                  )}
                  <p className="text-xs text-white/60 flex items-center gap-1.5">
                    {selected.totpEnabled ? (
                      <>
                        <ShieldCheck size={14} className="text-emerald-400" />
                        {t('admin.operators.mfa_on')}
                      </>
                    ) : (
                      <>
                        <ShieldOff size={14} className="text-amber-400" />
                        {t('admin.operators.mfa_off')}
                      </>
                    )}
                  </p>
                  {selected.ownPassword === false && (
                    <p className="text-xs text-white/60 flex items-center gap-1.5">
                      <KeyRound size={14} className="text-amber-400" />
                      {t('admin.operators.no_own_password')}
                    </p>
                  )}
                </div>

                <div className="py-4 space-y-2.5">
                  <h4 className="text-xs font-bold text-white/60">
                    {t('admin.operators.roles')}
                  </h4>
                  <RoleChecklist
                    catalog={rolesCatalog || []}
                    selected={selected.roles.map((r) => r.id)}
                    onChange={(roleIds) => rolesMutation.mutate(roleIds)}
                  />
                </div>

                <section className="py-4 space-y-2.5">
                  <h4 className="text-xs font-bold text-white/60">
                    {t('admin.operators.access_title')}
                  </h4>
                  <p className="text-xs text-white/60 leading-relaxed">
                    {selected.accessExpiresAt
                      ? t('admin.operators.access_ends_on', {
                          date: formatDay(
                            selected.accessExpiresAt,
                            i18n.language,
                          ),
                        })
                      : t('admin.operators.access_no_end')}
                  </p>
                  <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                    <Input
                      type="date"
                      label={t('admin.operators.access_ends_label')}
                      min={accessDays.min}
                      max={
                        selected.externalReviewer ? accessDays.max : undefined
                      }
                      value={accessDay}
                      onChange={(e) => setAccessDay(e.target.value)}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      isLoading={accessMutation.isPending}
                      disabled={!accessEndOf(accessDay)}
                      onClick={() => accessMutation.mutate(accessDay)}
                    >
                      {t('admin.operators.access_save')}
                    </Button>
                    {!selected.externalReviewer && selected.accessExpiresAt && (
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => accessMutation.mutate(null)}
                      >
                        {t('admin.operators.access_clear')}
                      </Button>
                    )}
                  </div>
                </section>

                <div className="py-4 space-y-2.5">
                  <h4 className="text-xs font-bold text-white/60">
                    {t('admin.operators.actions')}
                  </h4>
                  <div className={BUTTON_GROUP}>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() =>
                        statusMutation.mutate(
                          selected.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE',
                        )
                      }
                    >
                      {selected.status === 'ACTIVE'
                        ? t('admin.operators.disable')
                        : t('admin.operators.enable')}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      className="gap-2"
                      onClick={() => resetMfaMutation.mutate()}
                    >
                      <KeyRound size={14} />
                      {t('admin.operators.reset_mfa')}
                    </Button>
                  </div>
                  <div className={BUTTON_GROUP}>
                    <Button
                      type="button"
                      variant="secondary"
                      className="gap-2"
                      onClick={() => unlockMutation.mutate()}
                    >
                      <LockOpen size={14} />
                      {t('admin.operators.unlock')}
                    </Button>
                  </div>
                </div>
                {/* A proof only while no authenticator is set up, for an
                    external reviewer as for anyone. */}
                {selected.status === 'ACTIVE' && !selected.totpEnabled && (
                  <section className="py-4 space-y-2.5">
                    <h4 className="text-xs font-bold text-white/60">
                      {t('admin.operators.enrolment_title')}
                    </h4>
                    <p className="text-xs text-white/60 leading-relaxed">
                      {t(
                        hadAccess(selected)
                          ? 'admin.operators.enrolment_hint_code'
                          : 'admin.operators.enrolment_hint',
                      )}
                    </p>
                    <div className={BUTTON_GROUP}>
                      {!hadAccess(selected) && (
                        <Button
                          type="button"
                          variant="secondary"
                          className="gap-2"
                          isLoading={sendLinkMutation.isPending}
                          onClick={() => sendLinkMutation.mutate()}
                        >
                          <Mail size={14} />
                          {t('admin.operators.send_link')}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="secondary"
                        className="gap-2"
                        isLoading={issueCodeMutation.isPending}
                        onClick={() => issueCodeMutation.mutate()}
                      >
                        <KeyRound size={14} />
                        {t('admin.operators.issue_code')}
                      </Button>
                    </div>
                    {issuedCode?.id === selected.id && (
                      <div className="space-y-1.5 rounded-lg border border-brand-primary/30 bg-brand-primary/10 p-3">
                        <p className="text-xs font-bold text-white/80">
                          {t('admin.operators.code_title')}
                        </p>
                        <div className="flex items-center gap-2">
                          <p className="flex-1 font-mono text-base tracking-widest text-white break-all">
                            {issuedCode.code}
                          </p>
                          <button
                            type="button"
                            onClick={() => void copyIssuedCode()}
                            className="w-11 h-11 flex items-center justify-center rounded-xl bg-white/5 border border-white/10 text-white/80 hover:text-white shrink-0"
                            aria-label={t('admin.operators.copy_code')}
                          >
                            <Copy size={16} />
                          </button>
                        </div>
                        <p className="text-xs text-white/60 leading-relaxed">
                          {t('admin.operators.code_hint', {
                            hours: issuedCode.hours,
                          })}
                        </p>
                      </div>
                    )}
                  </section>
                )}
              </div>
            ) : null
          }
        />
      )}
    </div>
  );
}

function RoleChecklist({
  catalog,
  selected,
  onChange,
}: {
  catalog: AdminOperatorRoleOption[];
  selected: string[];
  onChange: (roleIds: string[]) => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-wrap gap-2">
      {catalog.map((role) => {
        const active = selected.includes(role.id);
        return (
          <button
            key={role.id}
            type="button"
            title={role.description || role.name}
            aria-pressed={active}
            onClick={() => onChange(switchRole(selected, role.id))}
            className={`px-3 min-h-11 rounded-lg text-xs font-semibold border transition-colors ${
              active
                ? 'bg-brand-primary/15 text-white border-brand-primary/30'
                : 'bg-white/5 text-white/60 border-white/10 hover:text-white'
            }`}
          >
            {t(`admin.operators.role_names.${role.name}`, {
              defaultValue: role.name,
            })}
          </button>
        );
      })}
    </div>
  );
}
