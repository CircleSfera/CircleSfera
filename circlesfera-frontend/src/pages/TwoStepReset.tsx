import { SECOND_STEP_RESET_AFTER_PASSWORD_DAYS } from '@circlesfera/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle, Clock, Loader2, ShieldOff, XCircle } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { Button } from '../components/ui';
import {
  BUTTON_FIT_WIDE,
  BUTTON_ROW,
  FIELD_COLUMN,
} from '../components/ui/buttonWidth';
import { Input } from '../components/ui/Input';
import LayoutWrapper from '../layouts/LayoutWrapper';
import { authApi, type OpenTwoStepReset } from '../services/auth.service';
import {
  apiErrorCode,
  apiErrorMessage,
  apiErrorStatus,
} from '../utils/apiErrorMessage';
import { formatMoment } from '../utils/format';

const LINK_INVALID = 'SECOND_STEP_RESET_LINK_INVALID';

/**
 * Confirms it. When the answer does not come, or says that the link no longer
 * works, it may be that this same confirmation was taken before: what holds
 * is what the link says now.
 */
async function confirmReset(
  token: string,
  password: string,
): Promise<OpenTwoStepReset> {
  try {
    return (await authApi.confirmTwoStepReset(token, password)).data;
  } catch (error) {
    const status = apiErrorStatus(error);
    const isInvalid = apiErrorCode(error) === LINK_INVALID;
    if (!isInvalid && status !== undefined && status < 500) throw error;
    const now = (await authApi.openTwoStepResetLink(token)).data;
    if (now.state === 'WAITING') return now;
    // The link still works, so it is not said that it does not.
    throw isInvalid ? new Error('Not confirmed') : error;
  }
}

/** What the page says at each moment: a mark, a title and a line. */
function Said({
  icon: Icon,
  tone,
  title,
  alert,
  children,
}: {
  icon: typeof Clock;
  tone: string;
  title: string;
  alert?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <Icon
        className={`mx-auto mb-4 h-14 w-14 ${tone}`}
        strokeWidth={1.5}
        aria-hidden
      />
      <h1 className="mx-auto mb-2 max-w-72 text-balance text-xl font-bold tracking-tight text-white">
        {title}
      </h1>
      <p
        className="mx-auto max-w-72 text-pretty text-sm text-white/80"
        role={alert ? 'alert' : undefined}
      >
        {children}
      </p>
    </>
  );
}

/**
 * The page of the emails about taking two-step verification off, for whoever
 * lost the app and the recovery codes. Without signing in, the person
 * confirms it with their password, or stops it with nothing but the link.
 * Opening it does neither: mail readers open links on their own.
 */
export default function TwoStepReset() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';
  // Another link opened on this same page starts from nothing: what was typed,
  // confirmed or stopped was of the one before.
  return <ResetOfLink key={token} token={token} />;
}

function ResetOfLink({ token }: { token: string }) {
  const { t, i18n } = useTranslation();
  const own = useId();
  const [password, setPassword] = useState('');

  const link = useQuery({
    // Its own, without the token: a key may be read or kept by others.
    queryKey: ['twoStepResetLink', own],
    queryFn: async () => (await authApi.openTwoStepResetLink(token)).data,
    enabled: token !== '',
    retry: false,
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const confirm = useMutation({
    mutationFn: () => confirmReset(token, password),
    onSettled: () => setPassword(''),
  });
  const stop = useMutation({
    mutationFn: () => authApi.stopTwoStepResetByLink(token),
  });

  const open: OpenTwoStepReset | undefined = confirm.data ?? link.data;
  // It ended while the page was open: in another tab, or from the settings.
  const isOver = [link.error, confirm.error, stop.error].some(
    (error) => apiErrorCode(error) === LINK_INVALID,
  );
  const failed = confirm.error ?? stop.error;
  const when = open && formatMoment(open.until, i18n.language);

  const stopButton = (
    <Button
      type="button"
      variant="secondary"
      isLoading={stop.isPending}
      disabled={stop.isPending || confirm.isPending}
      onClick={() => {
        // Its error, not what it answered: until this is done it still waits.
        if (confirm.isError) confirm.reset();
        stop.mutate();
      }}
      className={BUTTON_FIT_WIDE}
    >
      {t('auth.two_step_reset.stop')}
    </Button>
  );
  const failure = failed && (
    <p role="alert" className="mx-auto max-w-72 text-sm text-red-400">
      {apiErrorMessage(failed, t, 'auth.two_step_reset.failed')}
    </p>
  );

  const content = () => {
    if (stop.isSuccess) {
      return (
        <Said
          icon={CheckCircle}
          tone="text-green-400"
          title={t('auth.two_step_reset.stopped_title')}
        >
          {t(
            open?.removesPasskeys
              ? 'auth.two_step_reset.stopped_text_passkeys'
              : 'auth.two_step_reset.stopped_text',
          )}
        </Said>
      );
    }
    if (!token || isOver) {
      return (
        <Said
          icon={XCircle}
          tone="text-brand-secondary"
          title={t('auth.two_step_reset.invalid_title')}
          alert
        >
          {t('errors.codes.SECOND_STEP_RESET_LINK_INVALID')}
        </Said>
      );
    }
    if (link.isError) {
      return (
        <>
          <Said
            icon={XCircle}
            tone="text-brand-secondary"
            title={t('auth.two_step_reset.load_failed_title')}
            alert
          >
            {apiErrorMessage(link.error, t, 'auth.two_step_reset.failed')}
          </Said>
          <div className={`${BUTTON_ROW} mt-6`}>
            <Button
              type="button"
              variant="primary"
              isLoading={link.isFetching}
              onClick={() => link.refetch()}
              className={BUTTON_FIT_WIDE}
            >
              {t('auth.two_step_reset.retry')}
            </Button>
          </div>
        </>
      );
    }
    if (!open) {
      return (
        <Loader2
          className="mx-auto my-12 h-8 w-56 max-w-full animate-spin text-white/60"
          role="status"
          aria-label={t('common.loading')}
        />
      );
    }
    if (open.state === 'WAITING') {
      return (
        <>
          <Said
            icon={Clock}
            tone="text-brand-primary-text"
            title={t('auth.two_step_reset.waiting_title')}
          >
            {t(
              open.removesPasskeys
                ? 'auth.two_step_reset.waiting_text_passkeys'
                : 'auth.two_step_reset.waiting_text',
              { when },
            )}
          </Said>
          <p className="mx-auto mt-4 max-w-72 text-pretty text-sm text-white/60">
            {t(
              open.removesPasskeys
                ? 'auth.two_step_reset.waiting_stop_passkeys'
                : 'auth.two_step_reset.waiting_stop',
            )}
          </p>
          <div className="mt-6 space-y-4">
            {failure}
            <div className={BUTTON_ROW}>{stopButton}</div>
          </div>
        </>
      );
    }
    return (
      <>
        <Said
          icon={ShieldOff}
          tone="text-brand-primary-text"
          title={t(
            open.removesPasskeys
              ? 'auth.two_step_reset.confirm_title_passkeys'
              : 'auth.two_step_reset.confirm_title',
          )}
        >
          {t(
            open.removesPasskeys
              ? 'auth.two_step_reset.confirm_text_passkeys'
              : 'auth.two_step_reset.confirm_text',
          )}
        </Said>
        <form
          className="mt-6 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            stop.reset();
            confirm.mutate();
          }}
        >
          <div className={`${FIELD_COLUMN} text-left`}>
            <Input
              label={t('auth.two_step_reset.password')}
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-describedby="two-step-reset-password-hint"
            />
            <p
              id="two-step-reset-password-hint"
              className="mt-2 px-0.5 text-xs text-white/60"
            >
              {t('auth.two_step_reset.password_hint', {
                days: SECOND_STEP_RESET_AFTER_PASSWORD_DAYS,
              })}
            </p>
          </div>
          {failure}
          <div className={BUTTON_ROW}>
            <Button
              type="submit"
              variant="primary"
              isLoading={confirm.isPending}
              disabled={!password || confirm.isPending || stop.isPending}
              className={BUTTON_FIT_WIDE}
            >
              {t('auth.two_step_reset.confirm')}
            </Button>
          </div>
        </form>
        <p className="mx-auto mb-3 mt-6 max-w-72 text-pretty text-sm text-white/60">
          {t('auth.two_step_reset.confirm_stop')}
        </p>
        <div className={BUTTON_ROW}>{stopButton}</div>
      </>
    );
  };

  return (
    <LayoutWrapper showNavigation={false}>
      <div className="relative z-10 flex min-h-dvh items-center justify-center p-4">
        <div className="modal-glass w-fit max-w-full rounded-2xl px-6 py-8 text-center">
          {content()}
          <Link
            to="/accounts/login"
            className="mt-6 inline-flex min-h-11 items-center justify-center text-sm font-bold text-brand-primary-text hover:underline"
          >
            {t('auth.two_step_reset.sign_in')}
          </Link>
        </div>
      </div>
    </LayoutWrapper>
  );
}
