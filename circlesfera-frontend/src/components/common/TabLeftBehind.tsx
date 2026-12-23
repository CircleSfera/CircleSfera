import { useTranslation } from 'react-i18next';
import { reloadAsNewProfile } from '../../hooks/useProfileSwitch';
import { leaveSignedOut, useAuthStore } from '../../stores/authStore';
import { useTabLeftBehind } from '../../utils/sharedSession';
import { Button } from '../ui';
import { Dialog } from '../ui/Dialog';

const stay = () => {};

/**
 * Covers a tab whose session became someone else's in another one: nothing is
 * done as the new Profile while the one before is shown. It does not start
 * over by itself, as something may be half made here: it goes away if the
 * Profile is switched back in the other tab.
 */
export default function TabLeftBehind() {
  const { t } = useTranslation();
  const now = useTabLeftBehind((state) => state.now);
  const before = useAuthStore((state) => state.profile?.username);
  if (!now) return null;

  const { username } = now;
  const title = username
    ? t('auth.other_tab.switched_title', { username })
    : t('auth.other_tab.signed_out_title');
  return (
    <Dialog
      isOpen
      onClose={stay}
      hideCloseButton
      closeOnOverlayClick={false}
      ariaLabel={title}
      maxWidth="sm"
      overlayClassName="z-[10001]!"
    >
      <div className="flex flex-col gap-4 p-2 text-center">
        <h2 className="text-xl font-semibold text-white">{title}</h2>
        <p className="text-sm leading-relaxed text-gray-300">
          {username
            ? t('auth.other_tab.switched_message', { username: before })
            : t('auth.other_tab.signed_out_message')}
        </p>
        <Button
          onClick={() => (username ? reloadAsNewProfile() : leaveSignedOut())}
          variant="white"
          className="min-h-11 w-full"
        >
          {username
            ? t('auth.other_tab.switched_action', { username })
            : t('auth.other_tab.signed_out_action')}
        </Button>
      </div>
    </Dialog>
  );
}
