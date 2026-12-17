import { useMutation } from '@tanstack/react-query';
import { CheckCircle, Eye, EyeOff, KeyRound } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { authApi } from '../../services/auth.service';
import { useAuthStore } from '../../stores/authStore';
import {
  apiErrorCode,
  apiErrorDetails,
  apiErrorMessage,
  apiErrorStatus,
} from '../../utils/apiErrorMessage';
import { signInPathFor } from '../../utils/returnPath';
import { Button } from '../ui';
import { BUTTON_PAIR } from '../ui/buttonWidth';
import { Input } from '../ui/Input';

// The same minimum as registration and the reset from the email.
const PASSWORD_MIN = 8;
// The longest new password the other password forms accept.
const PASSWORD_MAX = 128;

type Field = 'current' | 'next' | 'form';
// What the person can do about a refusal of the whole form: reset the
// password by email first, or sign in again.
type FormAction = 'reset' | 'signIn';
type Errors = Partial<Record<Field, string>> & { action?: FormAction };

// A refusal that belongs next to one field: the code says which.
const FIELD_OF: Record<string, Field> = {
  CURRENT_PASSWORD_INCORRECT: 'current',
  PASSWORD_UNCHANGED: 'next',
  PASSWORD_LEAKED: 'next',
};

/**
 * A password field with a button that shows what was typed and hides it
 * again.
 */
function PasswordField({
  id,
  label,
  value,
  onChange,
  onBlur,
  autoComplete,
  error,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  autoComplete: 'current-password' | 'new-password';
  error?: string;
  hint?: string;
}) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  const hintId = `${id}-hint`;

  return (
    <div className="space-y-1.5">
      <Input
        id={id}
        type={visible ? 'text' : 'password'}
        label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        autoComplete={autoComplete}
        autoCapitalize="none"
        spellCheck={false}
        // The current password is taken whole, whatever its length: the
        // limit is only for a new one.
        maxLength={autoComplete === 'new-password' ? PASSWORD_MAX : undefined}
        required
        error={error}
        aria-describedby={error ? `${id}-error` : hint ? hintId : undefined}
        rightElement={
          <button
            type="button"
            onClick={() => setVisible((shown) => !shown)}
            aria-label={t(
              visible
                ? 'settings.security.password.hide'
                : 'settings.security.password.show',
            )}
            aria-pressed={visible}
            aria-controls={id}
            className="-mr-3 flex h-11 w-11 items-center justify-center rounded-full text-gray-400 transition-colors hover:bg-white/5 hover:text-white"
          >
            {visible ? (
              <EyeOff size={18} aria-hidden />
            ) : (
              <Eye size={18} aria-hidden />
            )}
          </button>
        }
      />
      {hint && !error ? (
        <p id={hintId} className="px-0.5 text-xs text-white/50">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Changes the password of the sign-in in use: the current one, the new one
 * and the new one again. The server signs out the other sessions of that
 * sign-in and emails the person; this session stays signed in.
 */
export function ChangePasswordSettings({
  onChanged,
}: {
  // Called once the password is changed, so the list of sessions is read
  // again.
  onChanged?: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const email = useAuthStore((state) => state.profile?.user?.email);
  const logout = useAuthStore((state) => state.logout);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [nextTouched, setNextTouched] = useState(false);
  const [errors, setErrors] = useState<Errors>({});

  const short = next.length < PASSWORD_MIN;
  const differ = repeat.length > 0 && next !== repeat;
  const ready = current.length > 0 && !short && next === repeat;

  const reset = () => {
    setCurrent('');
    setNext('');
    setRepeat('');
    setNextTouched(false);
    setErrors({});
  };

  const mutation = useMutation({
    mutationFn: () =>
      authApi.changePassword({ currentPassword: current, newPassword: next }),
    onSuccess: () => {
      reset();
      setOpen(false);
      setDone(true);
      onChanged?.();
    },
    onError: (error) => {
      const code = apiErrorCode(error);
      const field = code ? FIELD_OF[code] : undefined;
      if (code && field) {
        setErrors({ [field]: t(`errors.codes.${code}`) });
        return;
      }
      // Too many attempts to change the password for this sign-in: how long
      // to wait, in minutes, when the server says it.
      if (code === 'PASSWORD_CHANGE_LIMIT_REACHED') {
        const seconds = Number(apiErrorDetails(error)?.retryAfterSeconds);
        setErrors({
          form:
            Number.isFinite(seconds) && seconds > 0
              ? t('settings.security.password.limit', {
                  count: Math.ceil(seconds / 60),
                })
              : t('errors.codes.PASSWORD_CHANGE_LIMIT_REACHED'),
        });
        return;
      }
      // The account has to reset its password by email before it can
      // change it here.
      if (code === 'PASSWORD_RESET_REQUIRED') {
        setErrors({
          form: t('settings.security.password.reset_required'),
          action: 'reset',
        });
        return;
      }
      // The server does not recognise this session any more: signing in
      // again gives a new one.
      if (code === 'SESSION_NOT_KNOWN') {
        setErrors({
          form: t('errors.codes.SESSION_NOT_KNOWN'),
          action: 'signIn',
        });
        return;
      }
      // The server checks the length too: a 400 without a code of its own
      // is the new password refused as too short.
      if (
        apiErrorStatus(error) === 400 &&
        (!code || code === 'HTTP_EXCEPTION')
      ) {
        setErrors({ next: t('settings.security.password.too_short') });
        return;
      }
      setErrors({
        form: apiErrorMessage(error, t, 'settings.security.password.error'),
      });
    },
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    // Enter pressed twice before the button turns off sends one request.
    if (!ready || mutation.isPending) return;
    setErrors({});
    mutation.mutate();
  };

  const nextError =
    errors.next ??
    (nextTouched && next.length > 0 && short
      ? t('settings.security.password.too_short')
      : undefined);
  const repeatError = differ
    ? t('settings.security.password.mismatch')
    : undefined;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-primary/10 text-brand-primary-text">
          <KeyRound size={20} aria-hidden />
        </div>
        <div>
          <h3 className="text-lg font-bold tracking-tight text-white">
            {t('settings.security.password.title')}
          </h3>
          <p className="text-xs text-gray-300">
            {t('settings.security.password.desc')}
          </p>
        </div>
      </div>

      {done && !open && (
        <div
          role="status"
          className="flex items-center gap-3 rounded-xl border border-green-500/20 bg-green-500/10 p-4 text-sm text-green-400"
        >
          <CheckCircle size={18} className="shrink-0" aria-hidden />
          <span>{t('settings.security.password.success')}</span>
        </div>
      )}

      {!open && (
        <button
          type="button"
          onClick={() => {
            setDone(false);
            setOpen(true);
          }}
          className="min-h-11 rounded-full bg-brand-primary/10 px-5 text-sm font-semibold text-brand-primary-text transition-colors hover:bg-brand-primary/20"
        >
          {t('settings.security.password.open')}
        </button>
      )}

      {open && (
        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <p className="text-sm leading-relaxed text-white/70">
            {t('settings.security.password.effect')}
          </p>
          {/* For the browser's password manager: whose password this is. */}
          {email ? (
            <input
              type="email"
              value={email}
              autoComplete="username"
              readOnly
              hidden
            />
          ) : null}
          <div className="space-y-2">
            <PasswordField
              id={`${id}-current`}
              label={t('settings.security.password.current')}
              value={current}
              onChange={(value) => {
                setCurrent(value);
                setErrors(({ current: _, ...rest }) => rest);
              }}
              autoComplete="current-password"
              error={errors.current}
            />
            <Link
              to="/forgot-password"
              className="inline-flex min-h-11 items-center px-0.5 text-sm font-semibold text-brand-primary-text hover:underline"
            >
              {t('settings.security.password.forgot')}
            </Link>
          </div>
          <PasswordField
            id={`${id}-new`}
            label={t('settings.security.password.new')}
            value={next}
            onChange={(value) => {
              setNext(value);
              setErrors(({ next: _, ...rest }) => rest);
            }}
            onBlur={() => setNextTouched(true)}
            autoComplete="new-password"
            error={nextError}
            hint={t('settings.security.password.rule')}
          />
          <PasswordField
            id={`${id}-repeat`}
            label={t('settings.security.password.confirm')}
            value={repeat}
            onChange={setRepeat}
            autoComplete="new-password"
            error={repeatError}
          />
          {errors.form ? (
            <div role="alert" className="space-y-1">
              <p className="text-sm text-red-400">{errors.form}</p>
              {errors.action === 'reset' ? (
                <Link
                  to="/forgot-password"
                  className="inline-flex min-h-11 items-center px-0.5 text-sm font-semibold text-brand-primary-text hover:underline"
                >
                  {t('settings.security.password.reset_action')}
                </Link>
              ) : null}
              {errors.action === 'signIn' ? (
                <button
                  type="button"
                  onClick={() =>
                    void logout(undefined, signInPathFor(window.location))
                  }
                  className="inline-flex min-h-11 items-center px-0.5 text-sm font-semibold text-brand-primary-text hover:underline"
                >
                  {t('settings.security.password.sign_in_again')}
                </button>
              ) : null}
            </div>
          ) : null}
          <div className={BUTTON_PAIR}>
            <Button
              type="button"
              variant="ghost"
              size="md"
              className="min-h-11"
              disabled={mutation.isPending}
              onClick={() => {
                reset();
                setOpen(false);
              }}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              className="min-h-11"
              disabled={!ready || mutation.isPending}
              isLoading={mutation.isPending}
            >
              {t('settings.security.password.submit')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

export default ChangePasswordSettings;
