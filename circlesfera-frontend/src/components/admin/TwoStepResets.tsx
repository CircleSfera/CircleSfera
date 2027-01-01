import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  type AdminSignIn,
  type AdminTwoStepReset,
  adminApi,
  type StartTwoStepReset,
} from '../../services/admin.service';
import { useAdminAuthStore } from '../../stores/adminAuthStore';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { formatDateTime } from '../../utils/format';
import { queryKeys } from '../../utils/queryKeys';
import { Button } from '../ui';
import { adminToast } from './adminToast';
import { StartTwoStepResetDialog } from './StartTwoStepResetDialog';
import { isStepUpCancelled, useAdminStepUp } from './useAdminStepUp';

const isOpen = (reset: AdminTwoStepReset | null): reset is AdminTwoStepReset =>
  reset?.state === 'UNCONFIRMED' || reset?.state === 'WAITING';

// It cannot be started: said in place of the button, before anything is
// written. A server from before this says nothing, and then it may be.
const lacksDateOfBirth = (signIn: AdminSignIn) =>
  signIn.isTwoFactorEnabled &&
  !isOpen(signIn.reset) &&
  signIn.hasDateOfBirth === false;

// How the last request went: until when it waits, or how and when it ended.
function ResetState({ reset }: { reset: AdminTwoStepReset }) {
  const { t, i18n } = useTranslation();
  const { state, endedBy } = reset;
  const when = formatDateTime(
    (state === 'UNCONFIRMED' && reset.confirmBy) ||
      (state === 'WAITING' && reset.endsAt) ||
      reset.endedAt ||
      reset.confirmBy,
    i18n.language,
  );
  return (
    <div className="mt-1 space-y-0.5 text-xs text-white/60">
      <p className={isOpen(reset) ? 'text-amber-300' : undefined}>
        {t(`admin.two_step_reset.state.${state}`, { when })}
        {state === 'STOPPED' &&
          endedBy &&
          ` ${t(`admin.two_step_reset.ended_by.${endedBy}`)}`}
      </p>
      {reset.removesPasskeys && (
        <p>{t('admin.two_step_reset.removes_passkeys')}</p>
      )}
      <p>
        {t('admin.two_step_reset.started', {
          who: reset.startedBy ?? t('admin.user_preview.note_no_author'),
          when: formatDateTime(reset.createdAt, i18n.language),
        })}
      </p>
      <p>
        {reset.checks
          .map((check) => t(`admin.two_step_reset.check.${check}`))
          .join(' · ')}
      </p>
      <p className="whitespace-pre-wrap wrap-break-word text-white/80">
        {reset.note}
      </p>
    </div>
  );
}

// The second step of each sign-in of the account, and the way back for a
// person who lost it: staff start it here and may stop it, never take it off.
export default function TwoStepResets({ userId }: { userId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const canWrite = useAdminAuthStore((s) => s.hasPermission('users.write'));
  const stepUp = useAdminStepUp();
  const [starting, setStarting] = useState<AdminSignIn | null>(null);
  const key = queryKeys.admin('sign-ins', userId);
  const { data, isError } = useQuery({
    queryKey: key,
    queryFn: () => adminApi.getUserSignIns(userId).then((res) => res.data),
  });
  // Also after a refusal: it may have ended, or another be open, meanwhile.
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });

  const start = useMutation({
    mutationFn: ({
      signIn,
      checked,
    }: {
      signIn: AdminSignIn;
      checked: StartTwoStepReset;
    }) =>
      stepUp.run(() => adminApi.startTwoStepReset(userId, signIn.id, checked)),
    onSuccess: () => {
      setStarting(null);
      adminToast(t('admin.two_step_reset.started_toast'), 'success');
    },
    onError: (error) => {
      if (isStepUpCancelled(error)) return;
      adminToast(
        apiErrorMessage(error, t, 'admin.two_step_reset.start_error'),
        'error',
      );
    },
    onSettled: refresh,
  });
  const stop = useMutation({
    mutationFn: (resetId: string) => adminApi.stopTwoStepReset(userId, resetId),
    onSuccess: () =>
      adminToast(t('admin.two_step_reset.stopped_toast'), 'success'),
    onError: (error) =>
      adminToast(
        apiErrorMessage(error, t, 'admin.two_step_reset.stop_error'),
        'error',
      ),
    onSettled: refresh,
  });

  return (
    <section className="space-y-2" data-testid="two-step-resets">
      <h4 className="flex items-center gap-1.5 text-xs font-semibold text-white/60">
        <KeyRound size={12} aria-hidden />
        {t('admin.two_step_reset.title')}
      </h4>
      {isError && (
        <p className="text-sm text-white/80">
          {t('admin.two_step_reset.load_error')}
        </p>
      )}
      <ul className="divide-y divide-white/5">
        {data?.map((signIn) => (
          <li
            key={signIn.id}
            className="flex flex-col items-start justify-between gap-x-4 gap-y-2 py-2 lg:flex-row"
          >
            <div className="min-w-0">
              <p className="break-all text-sm text-white">{signIn.email}</p>
              <p className="text-xs text-white/60">
                {[
                  ...signIn.usernames.map((username) => `@${username}`),
                  t(
                    signIn.isTwoFactorEnabled
                      ? 'admin.two_step_reset.on'
                      : 'admin.two_step_reset.off',
                  ),
                ].join(' · ')}
              </p>
              {signIn.reset && <ResetState reset={signIn.reset} />}
              {signIn.isObjected && !isOpen(signIn.reset) && (
                <p className="mt-1 max-w-prose text-xs text-amber-300">
                  {t('admin.two_step_reset.objected')}
                </p>
              )}
              {lacksDateOfBirth(signIn) && (
                <p className="mt-1 text-xs text-white/60">
                  {t('errors.codes.SECOND_STEP_RESET_NO_BIRTH_DATE')}
                </p>
              )}
            </div>
            {canWrite &&
              (isOpen(signIn.reset) ? (
                <Button
                  type="button"
                  variant="secondary"
                  className="shrink-0"
                  isLoading={
                    stop.isPending && stop.variables === signIn.reset.id
                  }
                  disabled={stop.isPending}
                  onClick={() =>
                    stop.mutate((signIn.reset as AdminTwoStepReset).id)
                  }
                >
                  {t('admin.two_step_reset.stop')}
                </Button>
              ) : (
                signIn.isTwoFactorEnabled &&
                !lacksDateOfBirth(signIn) && (
                  <Button
                    type="button"
                    variant="secondary"
                    className="shrink-0"
                    onClick={() => setStarting(signIn)}
                  >
                    {t('admin.two_step_reset.start')}
                  </Button>
                )
              ))}
          </li>
        ))}
      </ul>
      {starting && (
        <StartTwoStepResetDialog
          email={starting.email}
          passkeys={starting.passkeys ?? 0}
          isObjected={starting.isObjected === true}
          saving={start.isPending}
          onClose={() => setStarting(null)}
          onStart={(checked) => start.mutate({ signIn: starting, checked })}
        />
      )}
      {stepUp.dialog}
    </section>
  );
}
