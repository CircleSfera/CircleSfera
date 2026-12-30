import { APPEAL_REASON_MIN_LENGTH, ApiErrorCode } from '@circlesfera/shared';
import { startAuthentication } from '@simplewebauthn/browser';
import { useMutation } from '@tanstack/react-query';
import { AlertOctagon, Fingerprint } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import TurnstileWidget from '../components/auth/TurnstileWidget';
import { Button } from '../components/ui';
import { BrandName } from '../components/ui/BrandName';
import {
  BUTTON_FIT,
  BUTTON_FIT_WIDE,
  BUTTON_ROW,
  FORM_COLUMN,
} from '../components/ui/buttonWidth';
import { useRegistrationOpen } from '../hooks/useRegistrationOpen';
import { useSecurityCheck } from '../hooks/useSecurityCheck';
import LayoutWrapper from '../layouts/LayoutWrapper';
import { authApi, passkeyApi, profileApi } from '../services';
import { apiClient } from '../services/api';
import {
  isSignOutNotice,
  type SignOutNotice,
  useAuthStore,
} from '../stores/authStore';
import type { LoginDto } from '../types';
import {
  apiErrorBody,
  apiErrorCode,
  apiErrorDetails,
  apiErrorMessage,
} from '../utils/apiErrorMessage';
import { logger } from '../utils/logger';
import {
  RETURN_PARAM,
  safeReturnPath,
  withReturnPath,
} from '../utils/returnPath';
import { getVisitorId } from '../utils/visitorId';

// The words for each notice signing out can leave for this page.
const SIGN_OUT_NOTICE_TEXT: Record<SignOutNotice, string> = {
  deletion_scheduled: 'settings.account.delete_scheduled',
};

// These sign-in outcomes arrive as the error code (or as the message, from
// older responses) and change the form instead of showing a message.
// A refusal with no code of its own carries the generic one, and then the
// outcome is in the message.
function signInErrorCode(error: any): string | undefined {
  const ownCode = apiErrorCode(error);
  return (
    (ownCode !== 'HTTP_EXCEPTION' && ownCode) ||
    apiErrorBody(error)?.message ||
    error.message
  );
}

// What the form itself tells, even after a right code.
const OUTCOMES_OF_THE_FORM: readonly (string | undefined)[] = [
  ApiErrorCode.ACCOUNT_BANNED,
  ApiErrorCode.ACCOUNT_SUSPENDED,
  ApiErrorCode.PASSWORD_RESET_REQUIRED,
];

const REFUSED_CHECKS: readonly string[] = [
  ApiErrorCode.CAPTCHA_FAILED,
  ApiErrorCode.CAPTCHA_REQUIRED,
];

export default function Login() {
  const navigate = useNavigate();
  const setAuthenticated = useAuthStore((state) => state.setAuthenticated);
  const setProfile = useAuthStore((state) => state.setProfile);
  const { t } = useTranslation();
  const registrationOpen = useRegistrationOpen();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const securityCheck = useSecurityCheck();
  // The step that asks for the code of the authenticator app, and the code.
  const [codeStep, setCodeStep] = useState(false);
  const [code, setCode] = useState('');
  // Whoever no longer has the app writes a recovery code instead.
  const [byRecovery, setByRecovery] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState('');
  const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined;

  // What signing out had to say (useAuthStore logout): shown once here, after
  // the app loaded again, and then taken off the address.
  const [searchParams, setSearchParams] = useSearchParams();
  const notice = searchParams.get('notice');
  useEffect(() => {
    if (!notice) return;
    if (isSignOutNotice(notice)) {
      toast.success(t(SIGN_OUT_NOTICE_TEXT[notice]), { id: 'sign-out-notice' });
    }
    setSearchParams(
      (params) => {
        params.delete('notice');
        return params;
      },
      { replace: true },
    );
  }, [notice, setSearchParams, t]);

  // Appeal state
  const [appealToken, setAppealToken] = useState<string | null>(null);
  const [appealReason, setAppealReason] = useState('');
  // Why the appeal cannot be sent yet, said once something is written.
  const reasonIsShort = appealReason.trim().length < APPEAL_REASON_MIN_LENGTH;
  const saysReasonShort = reasonIsShort && appealReason !== '';

  const appealMutation = useMutation({
    mutationFn: async () => {
      const res = await apiClient.post(
        '/appeals',
        { targetType: 'ACCOUNT_BAN', reason: appealReason.trim() },
        { headers: { 'x-appeal-token': appealToken } },
      );
      return res.data;
    },
    onSuccess: () => {
      toast.success(t('auth.login.appeal_success'));
      setAppealToken(null);
      setAppealReason('');
      // The refused sign-in still carries the appeal token; clearing it keeps
      // the appeal form from opening again.
      loginMutation.reset();
    },
    onError: (err: any) => {
      toast.error(apiErrorMessage(err, t, 'auth.login.appeal_error'));
    },
  });

  const loginMutation = useMutation({
    mutationFn: async (data: LoginDto) => {
      const visitorId = (await getVisitorId()) ?? undefined;
      return authApi.login({
        ...data,
        captchaToken: securityCheck.token || undefined,
        visitorId,
      });
    },
    onSuccess: async () => {
      handleLoginSuccess();
    },
    onError: (error, sent) => {
      const said = signInErrorCode(error);
      // A wrong code, or a try that did not arrive, asks for another code
      // here; an account that cannot come in is told in the form.
      setCodeStep(
        said === ApiErrorCode.TWO_FA_REQUIRED ||
          (!!(sent.twoFactorCode || sent.recoveryCode) &&
            !OUTCOMES_OF_THE_FORM.includes(said)),
      );
    },
    // The security check and the code are good for one try each. A recovery
    // code stays written: it may only need a letter put right.
    onSettled: () => {
      securityCheck.renew();
      setCode('');
    },
  });

  // The code is sent as soon as it is whole and the security check, drawn
  // again for this try, has its answer: whichever comes last.
  const { mutate: signIn, isPending: isSigningIn } = loginMutation;
  const codeWhole = codeStep && code.length === 6 && !isSigningIn;
  const waitsForCheck = codeWhole && !!siteKey && !securityCheck.token;
  const codeReady = codeWhole && !waitsForCheck;
  useEffect(() => {
    if (!codeReady) return;
    signIn({ identifier, password, twoFactorCode: code });
  }, [codeReady, signIn, identifier, password, code]);

  // From the code of the app to a recovery code and back, with what was said
  // of the other one gone.
  const askForRecovery = (asked: boolean) => {
    setByRecovery(asked);
    setCode('');
    setRecoveryCode('');
    setError(null);
    loginMutation.reset();
  };

  const leaveCodeStep = () => {
    setCodeStep(false);
    askForRecovery(false);
    // An answer given for the code is not kept for the password: its time
    // may have passed by then.
    securityCheck.renew();
  };

  // Back to what the visitor opened before signing in, or home.
  const returnPath = safeReturnPath(searchParams.get(RETURN_PARAM));

  const handleLoginSuccess = () => {
    setAuthenticated();
    profileApi
      .getMyProfile()
      .then((profileResponse) => {
        setProfile(profileResponse.data);
        navigate(returnPath, { replace: true });
      })
      .catch((err: unknown) => {
        logger.error('Failed to fetch profile:', err);
        navigate(returnPath, { replace: true }); // Go anyway
      });
  };

  // Whatever is written in the form: the passkey says whose it is.
  const handlePasskeyLogin = async () => {
    setPasskeyLoading(true);
    setError(null);

    try {
      // 1. Get options from server
      const optionsResponse = await passkeyApi.getLoginOptions();
      const options = optionsResponse.data;

      // 2. Start authentication in browser
      const authenticationResponse = await startAuthentication({
        optionsJSON: options,
      });

      // 3. Verify on server — returns JWT tokens on success
      await passkeyApi.verifyLogin(
        authenticationResponse as unknown as Record<string, unknown>,
        (await getVisitorId()) ?? undefined,
      );

      // If we reach here without an error, authentication was successful
      handleLoginSuccess();
    } catch (err: unknown) {
      // The browser and server texts are technical and not translated.
      logger.error('Passkey authentication error:', err);
      setError(
        // Closed by the person, or the device has none for this site.
        err instanceof Error && err.name === 'NotAllowedError'
          ? t('auth.login.passkey_none_used')
          : apiErrorMessage(err, t, 'auth.login.passkey_error', {
              signIn: true,
            }),
      );
    } finally {
      setPasskeyLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // The code of the app is sent by itself.
    if (codeStep && (!byRecovery || isSigningIn)) return;
    setError(null);
    if (siteKey && !securityCheck.token) {
      setError(t('auth.captcha_required'));
      return;
    }
    if (import.meta.env.PROD && !siteKey) {
      setError(t('auth.captcha_unavailable'));
      return;
    }
    loginMutation.mutate({
      identifier,
      password,
      ...(codeStep && { recoveryCode }),
    });
  };

  const err = loginMutation.error as any;
  const errorCode = err ? signInErrorCode(err) : undefined;
  const isCodeAskedFor = errorCode === ApiErrorCode.TWO_FA_REQUIRED;
  const isCodeWrong = errorCode === 'TWO_FACTOR_CODE_INVALID';
  const isBanned = errorCode === ApiErrorCode.ACCOUNT_BANNED;
  const isSuspended = errorCode === ApiErrorCode.ACCOUNT_SUSPENDED;
  const isPasswordResetRequired =
    errorCode === ApiErrorCode.PASSWORD_RESET_REQUIRED;
  // A refused security check is told as such, not as wrong credentials.
  const errorMessage = !err
    ? undefined
    : errorCode && REFUSED_CHECKS.includes(errorCode)
      ? t(`errors.codes.${errorCode}`)
      : // The words for a wrong code of the app ask to wait for the next one.
        isCodeWrong && loginMutation.variables?.recoveryCode
        ? t('settings.security.2fa.recovery.invalid')
        : apiErrorMessage(err, t, 'auth.login.default_error', { signIn: true });
  // Ban and suspension details arrive under `details`.
  const errorDetails = apiErrorDetails(err) as
    | {
        reason?: string;
        suspendedUntil?: string;
        appealToken?: string;
        cause?: string;
      }
    | undefined;
  const banReason = errorDetails?.reason;
  const suspendedUntil = errorDetails?.suspendedUntil;
  const receivedAppealToken = errorDetails?.appealToken;

  // A banned or suspended Profile can appeal without signing in.
  if ((isBanned || isSuspended) && receivedAppealToken && !appealToken) {
    setAppealToken(receivedAppealToken);
  }

  return (
    <LayoutWrapper showNavigation={false}>
      <div className="min-h-dvh flex items-center justify-center p-4">
        <div className={FORM_COLUMN}>
          <h1 className="mb-3 flex justify-center">
            <BrandName size="lg" />
          </h1>
          <p className="mb-8 text-center text-base text-white/60">
            {t('auth.login.welcome')}
          </p>

          <form onSubmit={handleSubmit} className="space-y-4 relative z-10">
            <div>
              <label
                htmlFor="identifier"
                className="block text-xs font-bold text-white/60 mb-1 px-1"
              >
                {t('auth.login.identifier_label')}
              </label>
              <input
                id="identifier"
                type="text"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                required
                className="input-glass w-full px-4 rounded-xl text-white placeholder:text-white/50 text-sm"
                style={{ height: 'var(--input-height-standard, 48px)' }}
                placeholder={t('auth.login.identifier_placeholder')}
                autoComplete="username"
                autoCapitalize="none"
              />
            </div>

            <div>
              <label
                htmlFor="password"
                className="block text-xs font-bold text-white/60 mb-1 px-1"
              >
                {t('auth.login.password_label')}
              </label>
              <input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="input-glass w-full px-4 rounded-xl text-white placeholder:text-white/50 text-sm"
                style={{ height: 'var(--input-height-standard, 48px)' }}
                placeholder={t('auth.login.password_placeholder')}
                autoComplete="current-password"
              />
            </div>

            <div className="flex justify-end">
              <Link
                to="/forgot-password"
                title={t('auth.login.forgot_password')}
                className="inline-flex min-h-11 min-w-11 items-center -my-3.5 text-xs font-semibold text-white/60 hover:text-white transition-colors"
              >
                {t('auth.login.forgot_password')}
              </Link>
            </div>

            {loginMutation.isError &&
              !codeStep &&
              !isCodeAskedFor &&
              !isSuspended &&
              !isPasswordResetRequired &&
              !appealToken && (
                <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-lg text-red-400 text-sm text-center">
                  {errorMessage || t('auth.login.default_error')}
                </div>
              )}

            {isPasswordResetRequired && (
              <div className="flex items-start gap-3 p-3 bg-amber-500/10 border border-amber-500/20 rounded-lg animate-in fade-in">
                <AlertOctagon className="text-amber-400 w-5 h-5 shrink-0" />
                <div className="text-xs text-amber-300 font-medium leading-tight">
                  <p>{t('auth.login.password_reset_required')}</p>
                  <Link
                    to="/forgot-password"
                    className="mt-2 inline-flex min-h-11 min-w-11 items-center font-bold text-white underline"
                  >
                    {t('auth.login.password_reset_required_cta')}
                  </Link>
                </div>
              </div>
            )}

            {isSuspended && (
              <div className="flex items-center gap-3 p-3 bg-amber-500/10 border border-amber-500/20 rounded-lg animate-in fade-in">
                <AlertOctagon className="text-amber-400 w-5 h-5 shrink-0" />
                <div className="text-xs text-amber-300 font-medium leading-tight">
                  <p>
                    {t('auth.login.suspended_message', {
                      date: suspendedUntil
                        ? new Date(suspendedUntil).toLocaleDateString()
                        : '',
                    })}
                  </p>
                  {banReason && (
                    <p className="mt-1 text-white/80 font-normal">
                      {t('auth.login.banned_reason_label')}: {banReason}
                    </p>
                  )}
                  {errorDetails?.cause === 'COMPROMISED' && (
                    <p className="mt-1 text-white/80 font-normal">
                      {t('auth.login.suspended_compromised')}
                    </p>
                  )}
                </div>
              </div>
            )}

            {error && (
              <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-lg text-red-400 text-sm text-center">
                {error}
              </div>
            )}

            {appealToken ? (
              <div className="space-y-4 animate-in fade-in">
                {!isSuspended && (
                  <div className="flex items-center gap-3 mb-4 p-3 bg-red-500/10 border border-red-500/20 rounded-lg">
                    <AlertOctagon className="text-red-400 w-5 h-5 shrink-0" />
                    <div className="text-xs text-red-400 font-medium leading-tight">
                      <p>{t('auth.login.banned_message')}</p>
                      {banReason && (
                        <p className="mt-1 text-white/80 font-normal">
                          {t('auth.login.banned_reason_label')}: {banReason}
                        </p>
                      )}
                    </div>
                  </div>
                )}
                <div>
                  <label
                    htmlFor="appealReason"
                    className="block text-xs font-bold text-white/60 mb-1 px-1"
                  >
                    {t('auth.login.appeal_reason_label')}
                  </label>
                  <textarea
                    id="appealReason"
                    value={appealReason}
                    onChange={(e) => setAppealReason(e.target.value)}
                    required
                    rows={4}
                    aria-invalid={saysReasonShort || undefined}
                    aria-describedby={
                      saysReasonShort ? 'appealReasonShort' : undefined
                    }
                    className="w-full px-3 py-2 bg-white/5 border border-white/10 rounded-xl focus:bg-white/10 focus:border-brand-primary/50 transition-all text-white placeholder:text-white/50 outline-none text-sm resize-none"
                    placeholder={t('auth.login.appeal_reason_placeholder')}
                  />
                  {saysReasonShort && (
                    <p
                      id="appealReasonShort"
                      className="mt-1 px-1 text-xs text-white/60"
                    >
                      {t('settings.appeals.reason_short', {
                        min: APPEAL_REASON_MIN_LENGTH,
                      })}
                    </p>
                  )}
                </div>
                <div className="space-y-3 pt-2">
                  <div className={BUTTON_ROW}>
                    <Button
                      type="button"
                      variant="primary"
                      onClick={() => appealMutation.mutate()}
                      isLoading={appealMutation.isPending}
                      disabled={appealMutation.isPending || reasonIsShort}
                      className={BUTTON_FIT}
                    >
                      {t('auth.login.submit_appeal')}
                    </Button>
                  </div>
                  <Button
                    variant="ghost"
                    type="button"
                    onClick={() => {
                      setAppealToken(null);
                      loginMutation.reset();
                    }}
                    className="button-alone"
                  >
                    {t('auth.login.back_to_login')}
                  </Button>
                </div>
              </div>
            ) : codeStep ? (
              <div className="space-y-4 animate-in fade-in">
                {byRecovery ? (
                  <div>
                    <label
                      htmlFor="recoveryCode"
                      className="block text-xs font-bold text-white/60 mb-1 px-1"
                    >
                      {t('settings.security.2fa.recovery.code_label')}
                    </label>
                    <input
                      id="recoveryCode"
                      type="text"
                      value={recoveryCode}
                      onChange={(e) => {
                        setRecoveryCode(e.target.value);
                        // What was said was of the code as it was before.
                        if (isCodeWrong) loginMutation.reset();
                      }}
                      required
                      maxLength={64}
                      readOnly={isSigningIn}
                      className="min-h-12 w-full px-2 bg-white/5 border border-white/10 rounded-xl focus:bg-white/10 focus:border-brand-primary/50 transition-all text-white placeholder:text-white/50 outline-none text-base font-mono text-center"
                      placeholder="xxxxx-xxxxx"
                      aria-invalid={isCodeWrong || undefined}
                      aria-describedby={
                        isCodeWrong ? 'codeError recoveryHint' : 'recoveryHint'
                      }
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                    <p
                      id="recoveryHint"
                      className="text-xs text-white/60 mt-2 text-center"
                    >
                      {t('auth.login.recovery_hint')}
                    </p>
                    <p className="text-xs text-white/60 mt-2 text-center">
                      {t('auth.login.recovery_none')}
                    </p>
                  </div>
                ) : (
                  <div>
                    <label
                      htmlFor="twoFactorCode"
                      className="block text-xs font-bold text-white/60 mb-1 px-1"
                    >
                      {t('auth.login.2fa_code')}
                    </label>
                    <input
                      id="twoFactorCode"
                      type="text"
                      inputMode="numeric"
                      value={code}
                      onChange={(e) =>
                        setCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                      }
                      readOnly={isSigningIn}
                      aria-busy={isSigningIn}
                      className="min-h-12 w-full px-2 bg-white/5 border border-white/10 rounded-xl focus:bg-white/10 focus:border-brand-primary/50 transition-all text-white placeholder:text-white/50 outline-none text-base tracking-[0.5em] font-mono text-center"
                      placeholder="000000"
                      autoComplete="one-time-code"
                    />
                    <p className="text-xs text-white/60 mt-2 text-center">
                      {t('auth.login.2fa_hint')}
                    </p>
                  </div>
                )}
                {loginMutation.isError && !isCodeAskedFor && (
                  <p
                    id="codeError"
                    role="alert"
                    className="text-center text-sm text-red-400"
                  >
                    {errorMessage}
                  </p>
                )}
                <TurnstileWidget
                  key={securityCheck.round}
                  onToken={securityCheck.onToken}
                />
                {waitsForCheck && (
                  <p
                    role="status"
                    className="text-center text-sm text-white/60"
                  >
                    {t('auth.captcha_required')}
                  </p>
                )}
                <div className="space-y-3">
                  {byRecovery && (
                    <Button
                      type="submit"
                      variant="primary"
                      isLoading={isSigningIn}
                      className="button-alone button-alone-wide"
                    >
                      {t('auth.login.sign_in')}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    type="button"
                    onClick={() => askForRecovery(!byRecovery)}
                    disabled={isSigningIn}
                    className="button-alone button-alone-wide"
                  >
                    {t(
                      byRecovery
                        ? 'settings.security.2fa.recovery.use_app'
                        : 'settings.security.2fa.recovery.use',
                    )}
                  </Button>
                  <Button
                    variant="ghost"
                    type="button"
                    onClick={leaveCodeStep}
                    disabled={isSigningIn}
                    className="button-alone button-alone-wide"
                  >
                    {t('auth.login.back_to_login')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-3 pt-2">
                <TurnstileWidget
                  key={securityCheck.round}
                  onToken={securityCheck.onToken}
                />
                <div className={BUTTON_ROW}>
                  <Button
                    type="submit"
                    data-testid="login-submit-button"
                    variant="primary"
                    isLoading={loginMutation.isPending}
                    disabled={loginMutation.isPending || passkeyLoading}
                    className={BUTTON_FIT_WIDE}
                  >
                    {t('auth.login.sign_in')}
                  </Button>
                </div>

                <div className="relative flex items-center gap-4 py-2">
                  <div className="flex-1 h-px bg-white/5"></div>
                  <span className="text-xs font-semibold text-white/60 ">
                    {t('auth.login.or')}
                  </span>
                  <div className="flex-1 h-px bg-white/5"></div>
                </div>

                <div className={BUTTON_ROW}>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handlePasskeyLogin}
                    isLoading={passkeyLoading}
                    disabled={loginMutation.isPending || passkeyLoading}
                    className={`${BUTTON_FIT_WIDE} flex items-center justify-center gap-3 hover:border-brand-primary/30 group`}
                  >
                    {!passkeyLoading && (
                      <Fingerprint className="w-5 h-5 text-brand-primary-text group-hover:scale-110 transition-transform" />
                    )}
                    {t('auth.login.passkey_btn')}
                  </Button>
                </div>
              </div>
            )}
          </form>

          <p className="mt-10 text-center text-white/60 text-sm font-medium">
            {t('auth.login.no_account')}{' '}
            <Link
              to={withReturnPath(
                '/accounts/signup',
                searchParams.get(RETURN_PARAM),
              )}
              className="inline-flex min-h-11 min-w-11 items-center -my-3 text-white hover:text-brand-primary-text font-bold transition-colors ml-1"
            >
              {registrationOpen === false
                ? t('waitlist.cta')
                : t('auth.login.sign_up_link')}
            </Link>
          </p>

          {/* Locked out, suspended or the address forgotten: support takes a
              request without a session. */}
          <p className="mt-4 text-center text-white/60 text-sm font-medium">
            {t('auth.login.cant_sign_in')}{' '}
            <Link
              to="/support"
              className="inline-flex min-h-11 min-w-11 items-center -my-3 text-white hover:text-brand-primary-text font-bold transition-colors ml-1"
            >
              {t('auth.login.contact_support')}
            </Link>
          </p>
        </div>
      </div>
    </LayoutWrapper>
  );
}
