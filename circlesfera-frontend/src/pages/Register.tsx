import {
  NEW_USERNAME_PATTERN_SOURCE,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
} from '@circlesfera/shared';
import { useMutation } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import TurnstileWidget from '../components/auth/TurnstileWidget';
import { Button } from '../components/ui';
import { BUTTON_FIT, BUTTON_ROW } from '../components/ui/buttonWidth';
import { useRegistrationOpen } from '../hooks/useRegistrationOpen';
import LayoutWrapper from '../layouts/LayoutWrapper';
import { authApi, profileApi } from '../services';
import { useAuthStore } from '../stores/authStore';
import { apiErrorCode } from '../utils/apiErrorMessage';
import { toAppLocale } from '../utils/appLocale';
import { logger } from '../utils/logger';
import {
  RETURN_PARAM,
  safeReturnPath,
  withReturnPath,
} from '../utils/returnPath';
import { getVisitorId } from '../utils/visitorId';

/**
 * Creates an account. While none can be created it goes to the front page,
 * where the Waitlist is joined.
 */
export default function Register() {
  const open = useRegistrationOpen();
  const [searchParams] = useSearchParams();
  if (open === undefined) return null;
  if (open) return <RegisterForm />;
  return (
    <Navigate
      to={withReturnPath('/', searchParams.get(RETURN_PARAM))}
      replace
    />
  );
}

function RegisterForm() {
  const navigate = useNavigate();
  // What the visitor opened before being asked for an account.
  const [searchParams] = useSearchParams();
  const returnTo = searchParams.get(RETURN_PARAM);
  const setAuthenticated = useAuthStore((state) => state.setAuthenticated);
  const setProfile = useAuthStore((state) => state.setProfile);
  const { t, i18n } = useTranslation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [noNewsletter, setNoNewsletter] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined;

  const onCaptchaToken = useCallback((token: string | null) => {
    setCaptchaToken(token);
  }, []);

  const registerMutation = useMutation({
    mutationFn: async () => {
      const visitorId = (await getVisitorId()) ?? undefined;
      return authApi.register({
        email,
        password,
        username,
        fullName,
        dateOfBirth,
        captchaToken: captchaToken || undefined,
        visitorId,
        locale: toAppLocale(i18n.resolvedLanguage ?? i18n.language),
        newsletter: !noNewsletter,
      });
    },
    onSuccess: async () => {
      setAuthenticated();
      let emailConfirmed: boolean | undefined;
      try {
        const profileResponse = await profileApi.getMyProfile();
        setProfile(profileResponse.data);
        emailConfirmed = profileResponse.data.emailConfirmed;
      } catch (error) {
        logger.error('Failed to fetch profile:', error);
      }
      toast.success(t('auth.register.success'), { duration: 5000 });
      // The onboarding steps save, which waits for a verified email: until
      // then the new account enters and looks around, from what it opened.
      navigate(
        emailConfirmed === false ? safeReturnPath(returnTo) : '/onboarding',
      );
    },
    // A refused sign-up (email or username taken, closed registration,
    // failed security check) used to leave the form silent.
    onError: (error) => {
      toast.error(
        apiErrorCode(error) === 'PASSWORD_LEAKED'
          ? t('errors.codes.PASSWORD_LEAKED')
          : t('auth.register.default_error'),
      );
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!dateOfBirth) {
      toast.error(t('auth.register.dob_required'));
      return;
    }
    const dob = new Date(dateOfBirth);
    const today = new Date();
    let age = today.getFullYear() - dob.getFullYear();
    const monthDiff = today.getMonth() - dob.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < dob.getDate())) {
      age -= 1;
    }
    if (age < 16) {
      toast.error(t('auth.register.age_error'));
      return;
    }
    if (siteKey && !captchaToken) {
      toast.error(t('auth.captcha_required'));
      return;
    }
    registerMutation.mutate();
  };

  return (
    <LayoutWrapper showNavigation={false}>
      <div className="min-h-dvh flex items-center justify-center py-3">
        <div className="modal-glass p-4 rounded-xl w-full max-w-sm relative overflow-hidden group">
          <div className="absolute top-0 left-0 right-0 h-1.5 bg-linear-to-r from-brand-primary via-brand-secondary to-brand-accent opacity-90" />
          <div className="absolute -top-24 -right-24 w-48 h-48 bg-brand-primary/20 rounded-full blur-3xl group-hover:bg-brand-primary/30 transition-colors duration-700"></div>
          <div className="absolute -bottom-24 -left-24 w-48 h-48 bg-brand-secondary/20 rounded-full blur-3xl group-hover:bg-brand-secondary/30 transition-colors duration-700"></div>

          <h1 className="brand-wordmark text-xl font-bold text-center mb-2 tracking-tighter">
            {t('auth.register.title')}
          </h1>
          <p className="text-white/60 text-center font-medium mb-6 text-xs">
            {t('auth.register.subtitle')}
          </p>

          <form onSubmit={handleSubmit} className="space-y-4 relative z-10">
            <div>
              <label
                htmlFor="email"
                className="block text-xs font-bold text-white/60 mb-1 px-1"
              >
                {t('auth.register.email_label')}
              </label>
              <input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="input-glass w-full px-4 text-white placeholder:text-white/50 text-sm"
                style={{ height: 'var(--input-height-standard, 48px)' }}
                placeholder={t('auth.register.email_placeholder')}
                autoComplete="email"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="username"
                  className="block text-xs font-bold text-white/60 mb-1 px-1"
                >
                  {t('auth.register.username_label')}
                </label>
                <input
                  id="username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                  minLength={USERNAME_MIN_LENGTH}
                  maxLength={USERNAME_MAX_LENGTH}
                  // The rule the server applies to a new name.
                  pattern={NEW_USERNAME_PATTERN_SOURCE}
                  title={t('settings.profiles.form.username_invalid')}
                  className="input-glass w-full px-4 text-white placeholder:text-white/50 text-sm"
                  style={{ height: 'var(--input-height-standard, 48px)' }}
                  placeholder={t('auth.register.username_placeholder')}
                  autoComplete="username"
                />
              </div>

              <div>
                <label
                  htmlFor="fullName"
                  className="block text-xs font-bold text-white/60 mb-1 px-1"
                >
                  {t('auth.register.fullname_label')}
                </label>
                <input
                  id="fullName"
                  type="text"
                  value={fullName}
                  maxLength={50}
                  onChange={(e) => setFullName(e.target.value)}
                  className="input-glass w-full px-4 text-white placeholder:text-white/50 text-sm"
                  style={{ height: 'var(--input-height-standard, 48px)' }}
                  placeholder={t('auth.register.fullname_placeholder')}
                  autoComplete="name"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="password"
                className="block text-xs font-bold text-white/60 mb-1 px-1"
              >
                {t('auth.register.password_label')}
              </label>
              <input
                id="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
                className="input-glass w-full px-4 text-white placeholder:text-white/50 text-sm"
                style={{ height: 'var(--input-height-standard, 48px)' }}
                placeholder={t('auth.register.password_placeholder')}
                autoComplete="new-password"
              />
            </div>

            <div>
              <label
                htmlFor="dateOfBirth"
                className="block text-xs font-bold text-white/60 mb-1 px-1"
              >
                {t('auth.register.dob_label')}
              </label>
              <input
                id="dateOfBirth"
                type="date"
                value={dateOfBirth}
                onChange={(e) => setDateOfBirth(e.target.value)}
                required
                className="input-glass w-full px-4 text-white placeholder:text-white/50 text-sm"
                style={{ height: 'var(--input-height-standard, 48px)' }}
                autoComplete="bday"
              />
              <p className="mt-1 px-1 text-xs text-white/60 font-medium">
                {t('auth.register.dob_hint')}
              </p>
            </div>

            {/* The newsletter is sent under the existing-customer exception:
                the person is told at sign-up and can say no here. */}
            <div className="px-1">
              <p className="text-xs text-white/60 font-medium">
                {t('auth.register.newsletter_notice')}
              </p>
              <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-3 text-sm text-white/80">
                <input
                  type="checkbox"
                  checked={noNewsletter}
                  onChange={(e) => setNoNewsletter(e.target.checked)}
                  className="h-5 w-5 shrink-0 accent-brand-primary"
                />
                {t('auth.register.newsletter_no')}
              </label>
            </div>

            <TurnstileWidget onToken={onCaptchaToken} />

            <div className={BUTTON_ROW}>
              <Button
                type="submit"
                variant="primary"
                isLoading={registerMutation.isPending}
                disabled={registerMutation.isPending}
                className={BUTTON_FIT}
              >
                {registerMutation.isPending
                  ? t('auth.register.sign_up_loading')
                  : t('auth.register.sign_up')}
              </Button>
            </div>

            <p className="text-center text-xs text-white/60 pt-2">
              {t('auth.register.has_account')}{' '}
              <Link
                to={withReturnPath('/accounts/login', returnTo)}
                className="inline-flex min-h-11 min-w-11 items-center justify-center -my-3 text-brand-primary-text font-bold hover:underline"
              >
                {t('auth.register.sign_in_link')}
              </Link>
            </p>
          </form>
        </div>
      </div>
    </LayoutWrapper>
  );
}
