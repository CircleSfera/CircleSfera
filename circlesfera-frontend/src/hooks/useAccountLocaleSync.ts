import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { usersApi } from '../services/users.service';
import { useAuthStore } from '../stores/authStore';
import { toAppLocale } from '../utils/appLocale';
import { queryKeys } from '../utils/queryKeys';

// Keeps the account language on the server equal to the language the app is
// shown in, so emails, notices and ads arrive in the same language. Runs when
// the session is confirmed and whenever the language changes. The lists with
// ads that were read meanwhile are read again.
export function useAccountLocaleSync() {
  const { i18n } = useTranslation();
  const queryClient = useQueryClient();
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const isSessionChecked = useAuthStore((state) => state.isSessionChecked);
  const accountLocale = useAuthStore((state) => state.profile?.user?.locale);
  const appLocale = toAppLocale(i18n.resolvedLanguage ?? i18n.language);

  useEffect(() => {
    if (!isAuthenticated || !isSessionChecked) return;
    if (accountLocale === appLocale) return;
    usersApi
      .updateLocale(appLocale)
      .then(async () => {
        const { profile, setProfile } = useAuthStore.getState();
        if (profile?.user) {
          setProfile({
            ...profile,
            user: { ...profile.user, locale: appLocale },
          });
        }
        for (const queryKey of [queryKeys.feed(), queryKeys.frames()]) {
          // One on its way may be of the language before.
          await queryClient.cancelQueries({ queryKey });
          void queryClient.invalidateQueries({ queryKey });
        }
      })
      .catch(() => {
        // Not critical: the next app load or language change tries again.
      });
  }, [
    isAuthenticated,
    isSessionChecked,
    accountLocale,
    appLocale,
    queryClient,
  ]);
}
