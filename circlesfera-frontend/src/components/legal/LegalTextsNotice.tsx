import {
  LEGAL_NOTICE_PREVIOUS,
  LEGAL_TEXTS_IN_FORCE_FROM,
  LEGAL_TEXTS_PREVIOUS_VERSION,
  LEGAL_TEXTS_VERSION,
  seenEarlierNoticeOfVersion,
  toldOfCurrentNotice,
} from '@circlesfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { isLegalPath, isTaskPath } from '../../layouts/contentShell';
import { profileApi } from '../../services';
import { legalNoticeApi } from '../../services/legalNotice.service';
import { useAuthStore } from '../../stores/authStore';
import type { ProfileWithUser } from '../../types';
import {
  getCookieConsent,
  onCookieConsentChange,
} from '../../utils/cookieConsent';
import { queryKeys } from '../../utils/queryKeys';
import { Button } from '../ui';
import { BUTTON_ALONE } from '../ui/buttonWidth';
import { legalTextsDay, legalTextsInForce } from './legalTextsDate';

/**
 * The Privacy Policy and the Terms promise to tell people in the app when
 * they change. Shown once to each signed-in person whose last seen version
 * is before the current version, with what the change is about, the way to
 * each text and their date; before that version is in force, it says the day
 * the texts change, and to a person not yet told of the version in force,
 * that one as well, so recording the current version as seen never skips a
 * change.
 * It blocks nothing: a card above the bottom bar, gone at "Got it" or
 * at any link, all of which record the version as seen. It waits for the
 * cookie banner, which sits in the same place, and is not drawn over the
 * legal pages nor over a screen where something is being done. A session acting as a team member's Profile carries no
 * account, so it shows nothing: the person sees it in their own.
 */
export default function LegalTextsNotice() {
  const { t, i18n } = useTranslation();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const { pathname } = useLocation();
  const queryClient = useQueryClient();
  const [dismissed, setDismissed] = useState(false);
  const [cookieChoiceMade, setCookieChoiceMade] = useState(
    () => getCookieConsent() !== null,
  );

  useEffect(() => onCookieConsentChange(() => setCookieChoiceMade(true)), []);

  const { data } = useQuery({
    queryKey: queryKeys.myProfile(),
    queryFn: () => profileApi.getMyProfile(),
    enabled: isAuthenticated,
  });
  const account = (data?.data as ProfileWithUser | undefined)?.user;

  const seen = useMutation({
    mutationFn: legalNoticeApi.markSeen,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.myProfile() });
    },
    // Not recorded: the card comes back, so the person can say it again.
    onError: () => setDismissed(false),
  });

  // What the person recorded, with the revision of the notice; an API from
  // before revisions existed sends the version alone.
  const recorded =
    account?.legalNoticeSeen !== undefined
      ? account.legalNoticeSeen
      : account?.legalNoticeSeenVersion;

  if (
    !isAuthenticated ||
    !account ||
    toldOfCurrentNotice(recorded) ||
    dismissed ||
    !cookieChoiceMade ||
    isLegalPath(pathname) ||
    isTaskPath(pathname)
  ) {
    return null;
  }

  // Told of the whole of the version before the current one. A person who was
  // not is told what changed in it too: the notice records the current
  // version, so there is no later one to say it.
  const toldOfPrevious =
    recorded === LEGAL_NOTICE_PREVIOUS || seenEarlierNoticeOfVersion(recorded);

  const dismiss = () => {
    setDismissed(true);
    seen.mutate();
  };

  const linkClass =
    'inline-flex h-11 items-center rounded-xl px-2 text-sm font-semibold text-brand-secondary hover:bg-white/8 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60';

  return (
    <section
      aria-labelledby="legal-notice-title"
      className="fixed inset-x-4 z-40 bottom-[calc(var(--nav-bottom-height)+env(safe-area-inset-bottom,0px)+12px)] md:inset-x-auto md:right-6 md:bottom-6 md:w-100"
    >
      <div className="mx-auto max-w-80 rounded-2xl border border-white/10 bg-surface-high p-4 shadow-2xl md:max-w-none">
        <div className="flex items-start gap-3">
          <FileText
            className="mt-0.5 size-5 shrink-0 text-brand-secondary"
            aria-hidden
          />
          <h2
            id="legal-notice-title"
            className="flex-1 text-sm font-semibold leading-5 text-white"
          >
            {legalTextsInForce()
              ? t('legalNotice.title', {
                  date: legalTextsDay(LEGAL_TEXTS_VERSION, i18n.language),
                })
              : toldOfPrevious
                ? t('legalNotice.title_upcoming', {
                    date: legalTextsDay(
                      LEGAL_TEXTS_IN_FORCE_FROM,
                      i18n.language,
                    ),
                  })
                : t('legalNotice.title_updated_and_upcoming', {
                    updated: legalTextsDay(
                      LEGAL_TEXTS_PREVIOUS_VERSION,
                      i18n.language,
                    ),
                    date: legalTextsDay(
                      LEGAL_TEXTS_IN_FORCE_FROM,
                      i18n.language,
                    ),
                  })}
          </h2>
        </div>
        <p className="mt-1 pl-8 text-sm leading-5 text-white/60">
          {t(toldOfPrevious ? 'legalNotice.about' : 'legalNotice.about_both')}
        </p>
        <div className="mt-2 flex flex-wrap gap-1 pl-6">
          <Link to="/privacy" className={linkClass} onClick={dismiss}>
            {t('legalNotice.privacy')}
          </Link>
          <Link to="/terms" className={linkClass} onClick={dismiss}>
            {t('legalNotice.terms')}
          </Link>
          <Link to="/guidelines" className={linkClass} onClick={dismiss}>
            {t('legalNotice.guidelines')}
          </Link>
        </div>
        <Button
          type="button"
          className={`mt-3 ${BUTTON_ALONE}`}
          onClick={dismiss}
        >
          {t('legalNotice.ok')}
        </Button>
      </div>
    </section>
  );
}
