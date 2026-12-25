import { useTranslation } from 'react-i18next';
import LeaveFromEmail from '../components/auth/LeaveFromEmail';
import { authApi } from '../services';

/** Leaves the newsletter from the link in one of them. */
export default function NewsletterUnsubscribe() {
  const { t } = useTranslation();
  return (
    <LeaveFromEmail
      title={t('newsletter.unsubscribe.title')}
      body={t('newsletter.unsubscribe.body')}
      button={t('newsletter.unsubscribe.button')}
      doneTitle={t('newsletter.unsubscribe.done_title')}
      doneBody={t('newsletter.unsubscribe.done_body')}
      error={t('newsletter.unsubscribe.error')}
      home={t('newsletter.unsubscribe.home')}
      leave={authApi.unsubscribeNewsletter}
    />
  );
}
