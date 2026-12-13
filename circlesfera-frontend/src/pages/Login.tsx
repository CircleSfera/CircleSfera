import { ApiErrorCode } from '@circlesfera/shared';
import { startAuthentication } from '@simplewebauthn/browser';
import { useMutation } from '@tanstack/react-query';
import { AlertOctagon, Fingerprint } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import TurnstileWidget from '../components/auth/TurnstileWidget';
import { Button } from '../components/ui';
import {
  BUTTON_FIT,
  BUTTON_FIT_WIDE,
  BUTTON_ROW,
} from '../components/ui/buttonWidth';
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

export default function Login() {
  const navigate = useNavigate();
  const setAuthenticated = useAuthStore((state) => state.setAuthenticated);
  const setProfile = useAuthStore((state) => state.setProfile);
  const { t } = useTranslation();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [passkeyLoading, setPasskeyLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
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

  const onCaptchaToken = useCallback((token: string | null) => {
    setCaptchaToken(token);
  }, []);

  const appealMutation = useMutation({
    mutationFn: async () => {
      const res = await apiClient.post(
        '/appeals',
        { targetType: 'ACCOUNT_BAN', reason: appealReason },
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
        captchaToken: captchaToken || undefined,
        visitorId,
      });
    },
    onSuccess: async () => {
      handleLoginSuccess();
    },
  });

  // Back to what the visitor opened before signing in (PD-095), or home.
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

  const handlePasskeyLogin = async () => {
    if (!identifier) {
      setError(t('auth.login.no_identifier'));
      return;
    }

    setPasskeyLoading(true);
    setError(null);

    try {
      // 1. Get options from server
      const optionsResponse = await passkeyApi.getLoginOptions(identifier);
      const options = optionsResponse.data;

      // 2. Start authentication in browser
      const authenticationResponse = await startAuthentication({
        optionsJSON: options,
      });

      // 3. Verify on server — returns JWT tokens on success
      await passkeyApi.verifyLogin(
        identifier,
        authenticationResponse as unknown as Record<string, unknown>,
      );

      // If we reach here without an error, authentication was successful
      handleLoginSuccess();
    } catch (err: unknown) {
      // The browser and server texts are technical and not translated.
      logger.error('Passkey authentication error:', err);
      setError(
        apiErrorMessage(err, t, 'auth.login.passkey_error', { signIn: true }),
      );
    } finally {
      setPasskeyLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (siteKey && !captchaToken) {
      setError(t('auth.captcha_required'));
      return;
    }
    if (import.meta.env.PROD && !siteKey) {
      setError(t('auth.captcha_unavailable'));
      return;
    }
    loginMutation.mutate({ identifier, password });
  };

  const err = loginMutation.error as any;
  // These sign-in outcomes arrive as the error code (or as the message, from
  // older responses) and change the form instead of showing a message.
  // A refusal with no code of its own carries the generic one, and then the
  // outcome is in the message.
  const ownCode = err ? apiErrorCode(err) : undefined;
  const errorCode = err
    ? (ownCode !== 'HTTP_EXCEPTION' && ownCode) ||
      apiErrorBody(err)?.message ||
      err.message
    : undefined;
  const is2FARequired = errorCode === ApiErrorCode.TWO_FA_REQUIRED;
  const isBanned = errorCode === ApiErrorCode.ACCOUNT_BANNED;
  const isSuspended = errorCode === ApiErrorCode.ACCOUNT_SUSPENDED;
  const isPasswordResetRequired =
    errorCode === ApiErrorCode.PASSWORD_RESET_REQUIRED;
  const errorMessage = err
    ? apiErrorMessage(err, t, 'auth.login.default_error', { signIn: true })
    : undefined;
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
        <div className="modal-glass p-4 rounded-xl w-full max-w-sm relative overflow-hidden group border border-white/5 shadow-2xl backdrop-blur-2xl">
          {/* Brand Accent Line */}
          <div className="absolute top-0 left-0 right-0 h-1.5 bg-linear-to-r from-brand-secondary via-brand-primary to-brand-blue opacity-90" />

          {/* Decorative glow */}
          <div className="absolute -top-24 -right-24 w-48 h-48 bg-brand-primary/20 rounded-full blur-3xl group-hover:bg-brand-primary/30 transition-colors duration-700"></div>
          <div className="absolute -bottom-24 -left-24 w-48 h-48 bg-brand-secondary/20 rounded-full blur-3xl group-hover:bg-brand-secondary/30 transition-colors duration-700"></div>

          <h1 className="brand-wordmark text-xl md:text-2xl font-black text-center mb-2 tracking-tighter">
            {t('auth.login.title')}
          </h1>
          <p className="text-gray-400 text-center font-bold mb-6 tracking-wide uppercase text-xs">
            {t('auth.login.welcome')}
          </p>

          <form onSubmit={handleSubmit} className="space-y-4 relative z-10">
            <div>
              <label
                htmlFor="identifier"
                className="block text-xs font-bold text-gray-400 uppercase tracking-widest mb-1 px-1"
              >
                {t('auth.login.identifier_label')}
              </label>
              <input
                id="identifier"
                type="text"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                required
                className="input-glass w-full px-4 rounded-xl text-white placeholder-gray-600 text-sm"
                style={{ height: 'var(--input-height-standard, 48px)' }}
                placeholder={t('auth.login.identifier_placeholder')}
                autoComplete="username"
                autoCapitalize="none"
              />
            </div>

            <div>
              <label
                htmlFor="password"
                className="block text-xs font-bold text-gray-400 uppercase tracking-widest mb-1 px-1"
              >
                {t('auth.login.password_label')}
              </label>
              <input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="input-glass w-full px-4 rounded-xl text-white placeholder-gray-600 text-sm"
                style={{ height: 'var(--input-height-standard, 48px)' }}
                placeholder={t('auth.login.password_placeholder')}
                autoComplete="current-password"
              />
            </div>

            <div className="flex justify-end">
              <Link
                to="/forgot-password"
                title={t('auth.login.forgot_password')}
                className="inline-flex min-h-11 min-w-11 items-center -my-3.5 text-xs font-semibold text-gray-400 hover:text-white transition-colors"
              >
                {t('auth.login.forgot_password')}
              </Link>
            </div>

            {loginMutation.isError &&
              !is2FARequired &&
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
                    <p className="mt-1 text-white/70 font-normal">
                      {t('auth.login.banned_reason_label')}: {banReason}
                    </p>
                  )}
                  {errorDetails?.cause === 'COMPROMISED' && (
                    <p className="mt-1 text-white/70 font-normal">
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
                    className="block text-xs font-bold text-gray-400 uppercase tracking-wide mb-1 px-1"
                  >
                    {t('auth.login.appeal_reason_label')}
                  </label>
                  <textarea
                    id="appealReason"
                    value={appealReason}
                    onChange={(e) => setAppealReason(e.target.value)}
                    required
                    rows={4}
                    className="w-full px-3 py-2 bg-white/5 border border-white/10 rounded-lg focus:bg-white/10 focus:border-brand-primary/50 transition-all text-white placeholder-gray-600 outline-none text-sm shadow-[0_0_15px_rgba(255,255,255,0.02)] resize-none"
                    placeholder={t('auth.login.appeal_reason_placeholder')}
                  />
                </div>
                <div className="space-y-3 pt-2">
                  <div className={BUTTON_ROW}>
                    <Button
                      type="button"
                      variant="primary"
                      onClick={() => appealMutation.mutate()}
                      isLoading={appealMutation.isPending}
                      disabled={
                        appealMutation.isPending || appealReason.length < 10
                      }
                      className={`${BUTTON_FIT} font-black text-xs md:text-sm tracking-wide uppercase py-1.5`}
                    >
                      {t('auth.login.submit_appeal')}
                    </Button>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setAppealToken(null);
                      loginMutation.reset();
                    }}
                    className="w-full text-xs text-gray-400 hover:text-white transition-colors uppercase tracking-wide font-bold pt-2"
                  >
                    {t('auth.login.back_to_login')}
                  </button>
                </div>
              </div>
            ) : is2FARequired ? (
              <div className="space-y-4 animate-in fade-in">
                <div>
                  <label
                    htmlFor="twoFactorCode"
                    className="block text-xs font-bold text-gray-400 uppercase tracking-wide mb-1 px-1"
                  >
                    {t('auth.login.2fa_code')}
                  </label>
                  <input
                    id="twoFactorCode"
                    type="text"
                    maxLength={6}
                    onChange={(e) => {
                      const code = e.target.value.replace(/\D/g, '');
                      if (code.length === 6) {
                        loginMutation.mutate({
                          identifier,
                          password,
                          twoFactorCode: code,
                        });
                      }
                    }}
                    className="w-full px-2 py-1.5 bg-white/5 border border-white/10 rounded-lg focus:bg-white/10 focus:border-brand-primary/50 transition-all text-white placeholder-gray-600 outline-none text-base tracking-[0.5em] font-mono text-center shadow-[0_0_15px_rgba(255,255,255,0.02)]"
                    placeholder="000000"
                    autoComplete="one-time-code"
                  />
                  <p className="text-xs text-gray-400 mt-2 text-center">
                    {t('auth.login.2fa_hint')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => loginMutation.reset()}
                  className="w-full text-xs text-gray-400 hover:text-white transition-colors uppercase tracking-wide font-bold pt-2"
                >
                  {t('auth.login.back_to_login')}
                </button>
              </div>
            ) : (
              <div className="space-y-3 pt-2">
                <TurnstileWidget onToken={onCaptchaToken} />
                <div className={BUTTON_ROW}>
                  <Button
                    type="submit"
                    data-testid="login-submit-button"
                    variant="white"
                    size="lg"
                    isLoading={loginMutation.isPending}
                    disabled={loginMutation.isPending || passkeyLoading}
                    className={`${BUTTON_FIT_WIDE} font-black text-sm tracking-wide`}
                  >
                    {t('auth.login.sign_in')}
                  </Button>
                </div>

                <div className="relative flex items-center gap-4 py-2">
                  <div className="flex-1 h-px bg-white/5"></div>
                  <span className="text-xs font-black text-gray-400 uppercase tracking-wide">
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
                    className={`${BUTTON_FIT_WIDE} flex items-center justify-center gap-3 py-1.5 font-bold text-xs md:text-sm hover:border-brand-primary/30 group`}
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

          <p className="mt-10 text-center text-gray-400 text-sm font-medium">
            {t('auth.login.no_account')}{' '}
            <Link
              to={withReturnPath(
                '/accounts/signup',
                searchParams.get(RETURN_PARAM),
              )}
              className="inline-flex min-h-11 min-w-11 items-center -my-3 text-white hover:text-brand-primary-text font-bold transition-colors ml-1"
            >
              {t('auth.login.sign_up_link')}
            </Link>
          </p>

          {/* Locked out, suspended or the address forgotten: support takes a
              request without a session. */}
          <p className="mt-4 text-center text-gray-400 text-sm font-medium">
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
