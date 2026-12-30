import { useMutation } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { CheckCircle, Loader2, Mail, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '../components/ui';
import { buttonLook } from '../components/ui/buttonLook';
import { FORM_COLUMN } from '../components/ui/buttonWidth';
import LayoutWrapper from '../layouts/LayoutWrapper';
import { authApi, profileApi } from '../services';
import { useAuthStore } from '../stores/authStore';
import { apiErrorCode, apiErrorMessage } from '../utils/apiErrorMessage';

/** What the page says when nothing went wrong and nothing was confirmed. */
function Note({ title, text }: { title: string; text: string }) {
  const { t } = useTranslation();
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.9 }}
      animate={{ opacity: 1, scale: 1 }}
      className="flex flex-col items-center gap-4 w-full"
      role="status"
    >
      <Mail
        className="w-16 h-16 text-brand-primary-text"
        strokeWidth={1.5}
        aria-hidden
      />
      <div className="text-center w-full">
        <h1 className="text-2xl font-bold mb-2 tracking-tighter text-white">
          {title}
        </h1>
        <p className="text-white/80 text-sm mb-6">{text}</p>
        <Link to="/" className={buttonLook('primary')}>
          {t('auth.verify.enter')}
        </Link>
      </div>
    </motion.div>
  );
}

export default function VerifyEmail() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>(
    token ? 'loading' : 'error',
  );
  const { t } = useTranslation();
  const [message, setMessage] = useState(
    token ? '' : t('auth.verify.no_token'),
  );
  const navigate = useNavigate();
  // Whoever is signed in asks for another link here, for the email they are
  // signed in with; anyone else signs in first.
  const isSignedIn = useAuthStore((s) => s.isAuthenticated);
  const sendAnother = useMutation({
    mutationFn: async () => (await authApi.resendVerification()).data,
  });
  // What is known of the email of whoever is signed in. A member of a team
  // is not told of their own: what they read is the Profile of the team, and
  // only their own can ask for a link.
  const [own, setOwn] = useState<'confirmed' | 'member' | 'unknown'>('unknown');
  const isConfirmed = own === 'confirmed' || sendAnother.data?.sent === false;

  useEffect(() => {
    // A signed-in account reloads its profile: with the email verified, the
    // app offers the onboarding steps it held back until now.
    const reloadProfile = async () => {
      if (!useAuthStore.getState().isAuthenticated) return 'unknown';
      try {
        const { data } = await profileApi.getMyProfile();
        useAuthStore.getState().setProfile(data);
        if (data.memberRole) return 'member';
        return data.emailConfirmed ? 'confirmed' : 'unknown';
      } catch {
        // The next session check loads it; the email is as it is anyway.
        return 'unknown';
      }
    };

    const verify = async () => {
      if (!token) {
        setOwn(await reloadProfile());
        return;
      }
      try {
        await authApi.verifyEmail(token);
        await reloadProfile();
        setStatus('success');
        setMessage(t('auth.verify.success'));
        setTimeout(() => navigate('/'), 3000);
      } catch (err: unknown) {
        const isOld = apiErrorCode(err) === 'VERIFICATION_LINK_INVALID';
        const mine = await reloadProfile();
        setOwn(mine);
        setStatus('error');
        setMessage(
          isOld && useAuthStore.getState().isAuthenticated
            ? t(
                mine === 'member'
                  ? 'auth.verify.link_old_member'
                  : 'auth.verify.link_old',
              )
            : apiErrorMessage(err, t, 'auth.verify.error'),
        );
      }
    };

    verify();
  }, [token, navigate, t]);

  return (
    <LayoutWrapper showNavigation={false}>
      <div className="min-h-dvh flex items-center justify-center p-4 relative z-10">
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 10 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.4, ease: [0.23, 1, 0.32, 1] }}
          className={FORM_COLUMN}
        >
          <div className="relative z-10 flex flex-col items-center">
            {status === 'loading' && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="flex flex-col items-center gap-4"
              >
                <div className="relative">
                  <div className="absolute inset-0 bg-brand-primary/20 blur-xl rounded-full" />
                  <Loader2
                    className="w-16 h-16 text-brand-primary-text animate-spin relative z-10"
                    strokeWidth={1.5}
                  />
                </div>
                <div className="text-center">
                  <h1 className="text-2xl font-bold mb-2 tracking-tighter text-white">
                    {t('auth.verify.loading_title')}
                  </h1>
                  <p className="text-white/80 text-sm font-medium">
                    {t('auth.verify.loading_desc')}
                  </p>
                </div>
              </motion.div>
            )}

            {status === 'success' && (
              <motion.div
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                className="flex flex-col items-center gap-4 w-full"
              >
                <div className="relative">
                  <div className="absolute inset-0 bg-green-500/20 blur-xl rounded-full" />
                  <CheckCircle
                    className="w-16 h-16 text-green-400 relative z-10"
                    strokeWidth={1.5}
                  />
                </div>
                <div className="text-center w-full">
                  <h1 className="text-2xl font-bold mb-2 tracking-tighter text-white">
                    {t('auth.verify.success_title')}
                  </h1>
                  <div className="p-4 bg-green-500/10 border border-green-500/20 rounded-lg mb-6">
                    <p className="text-green-400 text-sm font-medium">
                      {message}
                    </p>
                  </div>
                  <p className="text-white/80 text-sm mb-6">
                    {t('auth.verify.success_desc')}
                  </p>
                  <Link to="/accounts/login" className={buttonLook('primary')}>
                    {t('auth.verify.enter')}
                  </Link>
                </div>
              </motion.div>
            )}

            {status === 'error' && isConfirmed && (
              <Note
                title={t('auth.verify.already_title')}
                text={t('auth.verify.already')}
              />
            )}

            {sendAnother.isSuccess && !isConfirmed && (
              <Note
                title={t('auth.verify.sent_title')}
                text={t('auth.verify.sent_desc')}
              />
            )}

            {status === 'error' && !isConfirmed && !sendAnother.isSuccess && (
              <motion.div
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                className="flex flex-col items-center gap-4 w-full"
              >
                <div className="relative">
                  <div className="absolute inset-0 bg-red-500/20 blur-xl rounded-full" />
                  <XCircle
                    className="w-16 h-16 text-red-400 relative z-10"
                    strokeWidth={1.5}
                  />
                </div>
                <div className="text-center w-full">
                  <h1 className="text-2xl font-bold mb-2 tracking-tighter text-white">
                    {t('auth.verify.error_title')}
                  </h1>
                  <div className="p-4 bg-red-500/10 border border-red-500/20 rounded-lg mb-8">
                    <p className="text-red-400 text-sm font-medium">
                      {message}
                    </p>
                  </div>

                  {!isSignedIn && (
                    <Link
                      to="/accounts/login"
                      className={buttonLook('primary')}
                    >
                      {t('auth.verify.sign_in')}
                    </Link>
                  )}
                  {isSignedIn && own !== 'member' && (
                    <Button
                      type="button"
                      isLoading={sendAnother.isPending}
                      onClick={() => sendAnother.mutate()}
                    >
                      {t('auth.verify.send_another')}
                    </Button>
                  )}
                  <p
                    className="text-sm text-white/80 not-empty:mt-4"
                    aria-live="polite"
                  >
                    {sendAnother.isError &&
                      apiErrorMessage(
                        sendAnother.error,
                        t,
                        'auth.verify.resend_error',
                      )}
                  </p>
                  {isSignedIn && (
                    <Link
                      to="/"
                      className="mt-2 inline-flex min-h-11 items-center text-sm font-medium text-white/80 hover:text-white"
                    >
                      {t('auth.verify.enter')}
                    </Link>
                  )}
                </div>
              </motion.div>
            )}
          </div>
        </motion.div>
      </div>
    </LayoutWrapper>
  );
}
