import { motion } from 'framer-motion';
import { AlertCircle, ArrowLeft, CheckCircle, Lock } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '../components/ui';
import {
  BUTTON_FIT,
  BUTTON_ROW,
  FORM_COLUMN,
} from '../components/ui/buttonWidth';
import { authApi } from '../services';
import { apiErrorMessage } from '../utils/apiErrorMessage';

export default function ResetPassword() {
  const [searchParams] = useSearchParams();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [removePasskeys, setRemovePasskeys] = useState(false);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [passkeysKept, setPasskeysKept] = useState(false);
  const [error, setError] = useState('');
  const navigate = useNavigate();
  const token = searchParams.get('token');
  const { t } = useTranslation();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      setError(t('auth.reset_password.error_mismatch'));
      return;
    }
    if (!token) {
      setError(t('auth.reset_password.error_token'));
      return;
    }

    setLoading(true);
    setError('');

    try {
      const { data } = await authApi.resetPassword({
        token,
        newPassword,
        removePasskeys,
      });
      setSuccess(true);
      // What is left to do is read before going on.
      if (data?.passkeysKept) setPasskeysKept(true);
      else setTimeout(() => navigate('/accounts/login'), 3000);
    } catch (err: unknown) {
      setError(apiErrorMessage(err, t, 'auth.reset_password.default_error'));
    } finally {
      setLoading(false);
    }
  };

  if (success) {
    return (
      <div className="min-h-dvh flex items-center justify-center p-4">
        <motion.div
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          className={`${FORM_COLUMN} text-center`}
        >
          <div className="bg-green-500/10 w-20 h-20 rounded-full flex items-center justify-center mx-auto mb-6">
            <CheckCircle className="w-10 h-10 text-green-500" />
          </div>
          <h1 className="text-2xl font-bold mb-4">
            {t('auth.reset_password.success_title')}
          </h1>
          <p className="text-white/80 mb-6">
            {t('auth.reset_password.success_desc')}
          </p>
          {passkeysKept ? (
            <>
              <p role="alert" className="mb-6 text-sm text-white/80">
                {t('auth.reset_password.passkeys_kept')}
              </p>
              <div className={BUTTON_ROW}>
                <Button
                  className={BUTTON_FIT}
                  onClick={() => navigate('/accounts/login')}
                >
                  {t('auth.reset_password.go_to_login')}
                </Button>
              </div>
            </>
          ) : (
            <p className="text-xs text-white/60">
              {t('auth.reset_password.redirecting')}
            </p>
          )}
        </motion.div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh flex items-center justify-center p-4">
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className={FORM_COLUMN}
      >
        <h1 className="text-2xl font-bold mb-2">
          {t('auth.reset_password.title')}
        </h1>
        <p className="text-white/80 mb-8 text-sm">
          {t('auth.reset_password.subtitle')}
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <label
              htmlFor="newPassword"
              className="text-xs font-bold text-white/80 "
            >
              {t('auth.reset_password.new_password')}
            </label>
            <div className="relative">
              <Lock
                className="absolute left-3 top-1/2 -translate-y-1/2 text-white/60"
                size={18}
              />
              <input
                id="newPassword"
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full bg-white/5 border border-white/10 rounded-xl py-3 pl-10 pr-4 focus:outline-none focus:border-brand-primary transition-colors"
                autoComplete="new-password"
              />
            </div>
          </div>

          <div className="space-y-2">
            <label
              htmlFor="confirmPassword"
              className="text-xs font-bold text-white/80 "
            >
              {t('auth.reset_password.confirm_password')}
            </label>
            <div className="relative">
              <Lock
                className="absolute left-3 top-1/2 -translate-y-1/2 text-white/60"
                size={18}
              />
              <input
                id="confirmPassword"
                type="password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full bg-white/5 border border-white/10 rounded-xl py-3 pl-10 pr-4 focus:outline-none focus:border-brand-primary transition-colors"
                autoComplete="new-password"
              />
            </div>
          </div>

          <div>
            <label className="flex min-h-11 items-center gap-3 text-sm text-white">
              <input
                type="checkbox"
                checked={removePasskeys}
                onChange={(e) => setRemovePasskeys(e.target.checked)}
                aria-describedby="removePasskeysHint"
                className="h-5 w-5 shrink-0 accent-brand-primary"
              />
              {t('auth.reset_password.remove_passkeys')}
            </label>
            <p id="removePasskeysHint" className="pl-8 text-xs text-white/60">
              {t('auth.reset_password.remove_passkeys_hint')}
            </p>
          </div>

          {error && (
            <div className="flex items-center gap-2 text-red-500 text-sm bg-red-500/10 p-3 rounded-lg">
              <AlertCircle size={16} />
              <p>{error}</p>
            </div>
          )}

          <div className={BUTTON_ROW}>
            <Button
              type="submit"
              variant="primary"
              isLoading={loading}
              className={BUTTON_FIT}
            >
              {t('auth.reset_password.submit')}
            </Button>
          </div>
        </form>

        <div className="mt-8 text-center">
          <Link
            to="/accounts/login"
            className="text-white/80 hover:text-white inline-flex min-h-11 min-w-11 items-center gap-2 text-sm transition-colors"
          >
            <ArrowLeft size={16} /> {t('auth.reset_password.cancel')}
          </Link>
        </div>
      </motion.div>
    </div>
  );
}
