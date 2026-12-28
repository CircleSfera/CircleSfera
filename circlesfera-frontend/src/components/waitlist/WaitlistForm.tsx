import { useMutation } from '@tanstack/react-query';
import { CheckCircle } from 'lucide-react';
import { type FormEvent, useCallback, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { waitlistApi } from '../../services/waitlist.service';
import { toAppLocale } from '../../utils/appLocale';
import TurnstileWidget from '../auth/TurnstileWidget';
import { Button, Input } from '../ui';

// What the server takes for an email, near enough: a browser also takes one
// with no dot in its domain.
const LOOKS_LIKE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@.]{2,}$/;

const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined;

/**
 * Leaves an email to be sent the link that creates an account. `overPhoto`,
 * its box and its words stand out from what is behind.
 */
export function WaitlistForm({ overPhoto = false }: { overPhoto?: boolean }) {
  const { t, i18n } = useTranslation();
  const [email, setEmail] = useState('');
  // The bot check loads when the person starts to write, not for everyone
  // who only passes by the page.
  const [started, setStarted] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  // Each token is good for one try: after a failed one the check is redone.
  const [attempt, setAttempt] = useState(0);
  const onToken = useCallback((token: string | null) => {
    setCaptchaToken(token);
  }, []);

  const join = useMutation({
    mutationFn: (sent: string) =>
      waitlistApi.join({
        email: sent,
        locale: toAppLocale(i18n.resolvedLanguage ?? i18n.language),
        captchaToken: captchaToken || undefined,
      }),
    onError: () => {
      setCaptchaToken(null);
      setAttempt((n) => n + 1);
      toast.error(t('waitlist.error'));
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!LOOKS_LIKE_EMAIL.test(email.trim())) {
      toast.error(t('waitlist.email_invalid'));
      return;
    }
    if (SITE_KEY && !captchaToken) {
      toast.error(t('auth.captcha_required'));
      return;
    }
    join.mutate(email.trim());
  };

  if (join.isSuccess) {
    return (
      <div role="status" className="w-full text-center">
        <CheckCircle
          className="mx-auto mb-3 h-12 w-12 text-green-400"
          strokeWidth={1.5}
          aria-hidden
        />
        <p className="text-xl font-bold text-white">
          {t('waitlist.done_title')}
        </p>
        <p className="mx-auto mt-2 max-w-80 break-words text-balance text-sm leading-relaxed text-white/80">
          {t('waitlist.done_body', { email: join.variables })}
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="w-full space-y-4">
      {/* The box and its button in one line where there is room. */}
      <div className="flex flex-col items-center gap-3 sm:flex-row">
        <div
          className={`w-76 max-w-full rounded-xl sm:w-auto sm:flex-1 ${overPhoto ? 'bg-surface-raised' : ''}`}
        >
          <Input
            type="email"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setStarted(true);
            }}
            placeholder={t('waitlist.email_placeholder')}
            aria-label={t('waitlist.email_label')}
            autoComplete="email"
            maxLength={254}
            required
          />
        </div>
        <Button
          type="submit"
          variant="primary"
          isLoading={join.isPending}
          disabled={join.isPending}
          className="shrink-0"
        >
          {t('waitlist.button')}
        </Button>
      </div>
      {started && <TurnstileWidget key={attempt} onToken={onToken} />}
      <p
        className={`text-center text-xs leading-relaxed ${overPhoto ? 'text-white/80' : 'text-white/60'}`}
      >
        {t('waitlist.note')}{' '}
        <Link
          to="/privacy"
          className="-my-3 inline-flex min-h-11 items-center font-semibold text-white/80 underline underline-offset-2 hover:text-white"
        >
          {t('waitlist.privacy')}
        </Link>
      </p>
    </form>
  );
}
