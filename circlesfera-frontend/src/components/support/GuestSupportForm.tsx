import { ApiErrorCode } from '@circlesfera/shared';
import { useMutation } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { type FormEvent, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import {
  type SupportRequest,
  supportApi,
} from '../../services/support.service';
import {
  apiErrorBody,
  apiErrorCode,
  apiErrorMessage,
  apiErrorStatus,
} from '../../utils/apiErrorMessage';
import { toAppLocale } from '../../utils/appLocale';
import { withReturnPath } from '../../utils/returnPath';
import TurnstileWidget from '../auth/TurnstileWidget';
import { MarketingCTA } from '../marketing';
import { Input } from '../ui/Input';
import { Select } from '../ui/Select';
import { Textarea } from '../ui/Textarea';
import { SuggestedArticles } from './SuggestedArticles';

type Category = SupportRequest['category'];
const CATEGORIES: readonly Category[] = [
  'ACCOUNT',
  'PAYMENTS',
  'CONTENT',
  'OTHER',
];

// Signing in brings the person back here, to their requests.
const SIGN_IN_TO_SUPPORT = withReturnPath('/accounts/login', '/support');

// What went wrong, in the reader's language. The bot check is refused as the
// message of a 400; a 400 with a list of messages is a field the server did
// not accept; 429 is the throttle of the connection, of the address or of the
// form; 503, the form closed for a while.
function guestErrorMessage(error: unknown, t: TFunction): string {
  const said = apiErrorCode(error);
  const message = apiErrorBody(error)?.message;
  const refused = (code: ApiErrorCode) => said === code || message === code;
  if (refused(ApiErrorCode.CAPTCHA_REQUIRED)) {
    return t('errors.codes.CAPTCHA_REQUIRED');
  }
  if (refused(ApiErrorCode.CAPTCHA_FAILED)) {
    return t('errors.codes.CAPTCHA_FAILED');
  }
  const status = apiErrorStatus(error);
  // Too many from this address or connection, or the form busy for everyone:
  // either way the answer is to wait.
  if (status === 429) return t('supportPage.guest.error_too_many');
  // Requests without an account are paused for a while.
  if (status === 503) return t('supportPage.guest.error_unavailable');
  if (status === 400 && Array.isArray(message)) {
    return t('supportPage.guest.error_invalid');
  }
  return apiErrorMessage(error, t, 'supportPage.error_generic');
}

/**
 * The support form of whoever is not signed in: no account, a forgotten
 * address, locked out or suspended. The answer goes by email to the address
 * written here, which nobody has proven is theirs, so the request is never
 * joined to an account and cannot be followed in the app.
 */
export function GuestSupportForm() {
  const { t, i18n } = useTranslation();
  const [email, setEmail] = useState('');
  const [category, setCategory] = useState<Category | ''>('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  // A bot check answer is good for one try: after a refusal the check is
  // drawn again for the next one.
  const [captchaRound, setCaptchaRound] = useState(0);
  const onCaptchaToken = useCallback((token: string | null) => {
    setCaptchaToken(token);
  }, []);

  const send = useMutation({
    mutationFn: () =>
      supportApi.guestRequest({
        email: email.trim(),
        subject: subject.trim(),
        message: message.trim(),
        category: category || undefined,
        locale: toAppLocale(i18n.resolvedLanguage ?? i18n.language),
        captchaToken: captchaToken || undefined,
      }),
    // A bot-check token works once: sent, it is spent whatever the answer,
    // and the check is drawn again for the next request.
    onSettled: () => {
      setCaptchaToken(null);
      setCaptchaRound((round) => round + 1);
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    send.mutate();
  };

  // Writing again keeps the address: it is where the answers go.
  const writeAgain = () => {
    setSubject('');
    setMessage('');
    setCategory('');
    send.reset();
  };

  if (send.isSuccess) {
    const reference = send.data.data.reference;
    return (
      <div
        className="space-y-3 rounded-xl border border-brand-primary/30 bg-brand-primary/10 p-4 text-sm"
        role="status"
      >
        <p className="text-base font-semibold text-white">
          {t('supportPage.guest.success_title', { reference })}
        </p>
        <p className="text-white/70">
          {t('supportPage.guest.success_body', { email: email.trim() })}
        </p>
        <p className="text-white/70">
          {t('supportPage.guest.success_follow_up', { reference })}
        </p>
        <div className="flex flex-col gap-3 pt-1 sm:flex-row">
          <MarketingCTA variant="secondary" onClick={writeAgain}>
            {t('supportPage.guest.write_again')}
          </MarketingCTA>
          <MarketingCTA to={SIGN_IN_TO_SUPPORT} variant="ghost">
            {t('common.footer.login')}
          </MarketingCTA>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <Input
        id="guest-email"
        type="email"
        label={t('supportPage.guest.email_label')}
        autoComplete="email"
        inputMode="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder={t('supportPage.guest.email_placeholder')}
        maxLength={320}
        required
        disabled={send.isPending}
      />

      <Select
        id="guest-category"
        label={t('supportPage.category_label')}
        value={category}
        onChange={(e) => setCategory(e.target.value as Category)}
        required
        disabled={send.isPending}
      >
        <option value="" disabled className="bg-surface-raised">
          {t('supportPage.category_placeholder')}
        </option>
        {CATEGORIES.map((value) => (
          <option key={value} value={value} className="bg-surface-raised">
            {t(`supportPage.category.${value}`)}
          </option>
        ))}
      </Select>

      <Input
        id="guest-subject"
        label={t('supportPage.subject_label')}
        value={subject}
        onChange={(e) => setSubject(e.target.value)}
        placeholder={t('supportPage.subject_placeholder')}
        maxLength={100}
        required
        disabled={send.isPending}
      />

      <Textarea
        id="guest-message"
        label={t('supportPage.message_label')}
        rows={6}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        placeholder={t('supportPage.message_placeholder')}
        maxLength={2000}
        required
        disabled={send.isPending}
        className="min-h-32"
      />

      {/* The answer may already be written: offer it before sending */}
      <SuggestedArticles subject={subject} />

      <TurnstileWidget key={captchaRound} onToken={onCaptchaToken} />

      {send.isError && (
        <p className="text-sm text-brand-secondary" role="alert">
          {guestErrorMessage(send.error, t)}
        </p>
      )}

      <MarketingCTA
        type="submit"
        variant="primary"
        className="w-full"
        disabled={send.isPending}
      >
        {send.isPending ? t('supportPage.submitting') : t('supportPage.submit')}
      </MarketingCTA>

      <p className="text-sm leading-relaxed text-white/60">
        {t('supportPage.guest.sign_in_hint')}{' '}
        <Link
          to={SIGN_IN_TO_SUPPORT}
          className="-my-3 inline-flex min-h-11 items-center font-semibold text-white underline-offset-4 hover:text-brand-primary-text hover:underline"
        >
          {t('supportPage.guest.sign_in_link')}
        </Link>
      </p>
    </form>
  );
}
