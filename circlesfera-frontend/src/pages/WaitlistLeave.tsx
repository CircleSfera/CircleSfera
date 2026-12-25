import { useTranslation } from 'react-i18next';
import LeaveFromEmail from '../components/auth/LeaveFromEmail';
import { waitlistApi } from '../services/waitlist.service';

/** Leaves the Waitlist from the link in one of its emails. */
export default function WaitlistLeave() {
  const { t } = useTranslation();
  return (
    <LeaveFromEmail
      title={t('waitlist.leave.title')}
      body={t('waitlist.leave.body')}
      button={t('waitlist.leave.button')}
      doneTitle={t('waitlist.leave.done_title')}
      doneBody={t('waitlist.leave.done_body')}
      error={t('waitlist.leave.error')}
      home={t('waitlist.leave.home')}
      leave={waitlistApi.leave}
    />
  );
}
