import { Mail, UserCheck } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import SEO from '../components/common/SEO';
import {
  MarketingCTA,
  MarketingPage,
  MarketingPageHeader,
} from '../components/marketing';
import { ITEM_TITLE } from '../components/marketing/titles';
import { GuestSupportForm } from '../components/support/GuestSupportForm';
import { MyRequests } from '../components/support/MyRequests';
import { SuggestedArticles } from '../components/support/SuggestedArticles';
import { IconTile } from '../components/ui/IconTile';
import { Input } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { Textarea } from '../components/ui/Textarea';
import { apiClient } from '../services/api';
import { useAuthStore } from '../stores/authStore';
import { apiErrorMessage } from '../utils/apiErrorMessage';

const STEPS = ['s2', 's3'] as const;
const STEP_ICONS = { s2: UserCheck, s3: Mail } as const;

export const Support = () => {
  const { t } = useTranslation();
  const profile = useAuthStore((state) => state.profile);
  const userEmail = profile?.user?.email || '';
  const userId = profile?.userId || profile?.user?.id;
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState<
    'idle' | 'loading' | 'success' | 'error'
  >('idle');
  const [errorMessage, setErrorMessage] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setStatus('loading');
    setErrorMessage('');

    try {
      await apiClient.post('/support/tickets', {
        email: userEmail,
        subject,
        message,
        category: category || undefined,
        userId: userId,
      });
      setStatus('success');
      setSubject('');
      setMessage('');
      setCategory('');
    } catch (error: unknown) {
      setStatus('error');
      // The API client rejects with { status, data }, never an Axios error.
      setErrorMessage(apiErrorMessage(error, t, 'supportPage.error_generic'));
    }
  };

  return (
    <MarketingPage>
      <SEO
        title={t('supportPage.seo_title')}
        description={t('supportPage.seo_desc')}
      />

      <div className="mx-auto w-full max-w-6xl px-6 pb-16 pt-12 sm:pb-24 sm:pt-20">
        <div className="mx-auto grid w-fit max-w-full gap-x-28 gap-y-12 lg:grid-cols-[26rem_24rem] lg:grid-rows-[auto_1fr]">
          <MarketingPageHeader
            beside
            title={t('supportPage.title')}
            description={t('supportPage.description')}
          />
          <div className="mx-auto w-76 max-w-full lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:w-full">
            {/* What they already wrote, before the form to write again */}
            {userEmail && <MyRequests />}
            <p className="mb-6 text-base leading-relaxed text-white/60">
              {userEmail
                ? t('supportPage.write_desc')
                : t('supportPage.guest.write_desc')}
            </p>
            {/* Without a session: whoever cannot sign in still writes, and
                is answered by email at the address they give. */}
            {!userEmail ? (
              <GuestSupportForm />
            ) : status === 'success' ? (
              <div
                className="rounded-xl border border-brand-primary/30 bg-brand-primary/10 p-4 text-sm text-white/80"
                role="status"
              >
                <p className="font-semibold mb-1 text-white">
                  {t('supportPage.success_title')}
                </p>
                <p className="text-white/60">
                  {t('supportPage.success_body', { email: userEmail })}
                </p>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-5">
                <Select
                  id="category"
                  label={t('supportPage.category_label')}
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  required
                  disabled={status === 'loading'}
                >
                  <option value="" disabled className="bg-surface-raised">
                    {t('supportPage.category_placeholder')}
                  </option>
                  {(['ACCOUNT', 'PAYMENTS', 'CONTENT', 'OTHER'] as const).map(
                    (value) => (
                      <option
                        key={value}
                        value={value}
                        className="bg-surface-raised"
                      >
                        {t(`supportPage.category.${value}`)}
                      </option>
                    ),
                  )}
                </Select>

                <Input
                  id="subject"
                  label={t('supportPage.subject_label')}
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder={t('supportPage.subject_placeholder')}
                  required
                  disabled={status === 'loading'}
                />

                <Textarea
                  id="message"
                  label={t('supportPage.message_label')}
                  rows={6}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder={t('supportPage.message_placeholder')}
                  required
                  disabled={status === 'loading'}
                />

                {/* The answer may already be written: offer it before sending */}
                <SuggestedArticles subject={subject} />

                {status === 'error' && (
                  <p className="text-sm text-brand-secondary" role="alert">
                    {errorMessage}
                  </p>
                )}

                <MarketingCTA
                  type="submit"
                  variant="primary"
                  className="button-alone"
                  disabled={status === 'loading'}
                >
                  {status === 'loading'
                    ? t('supportPage.submitting')
                    : t('supportPage.submit')}
                </MarketingCTA>
              </form>
            )}
          </div>

          <section className="mx-auto w-76 max-w-full lg:mx-0 lg:w-full">
            <h2 className={ITEM_TITLE}>{t('supportPage.steps_title')}</h2>
            <ol className="mt-4 space-y-5">
              {STEPS.map((step) => (
                <li key={step} className="flex gap-4">
                  <IconTile icon={STEP_ICONS[step]} size="sm" />
                  <div>
                    <h3 className="text-lg font-bold tracking-tight text-white">
                      {t(`supportPage.steps.${step}_title`)}
                    </h3>
                    <p className="mt-1 text-base leading-relaxed text-white/60">
                      {t(`supportPage.steps.${step}_desc`)}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
            {/* The answer may already be written down */}
            <p className="mt-6 text-base leading-relaxed text-white/60">
              {t('supportPage.maybe_answered')}{' '}
              <Link
                to="/help"
                className="-my-3 inline-flex min-h-11 items-center font-bold text-white underline-offset-4 transition-colors hover:text-brand-primary-text hover:underline"
              >
                {t('supportPage.help.help_title')}
              </Link>
            </p>
          </section>
        </div>
      </div>
    </MarketingPage>
  );
};
