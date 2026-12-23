import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { reloadAsNewProfile } from '../../hooks/useProfileSwitch';
import { realtimeService } from '../../services/realtime.service';
import { leaveSignedOut } from '../../stores/authStore';
import { useCallStore } from '../../stores/useCallStore';
import { signInPathFor } from '../../utils/returnPath';
import { useTabLeftBehind } from '../../utils/sharedSession';
import { Button } from '../ui';
import { Dialog } from '../ui/Dialog';

const stay = () => {};
/** What the buttons of a call, which stays over the notice, are used with. */
const CONTROL_KEYS = ['Tab', 'Enter', ' '];

/**
 * Covers a tab whose session became someone else's in another one: nothing is
 * done as the new Profile while the one before is shown. It does not start
 * over by itself, as something may be half made here: it goes away if the
 * Profile is switched back in the other tab. A call goes on over it, so that
 * it can be ended.
 */
export default function TabLeftBehind() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const now = useTabLeftBehind((state) => state.now);
  const action = useRef<HTMLDivElement>(null);
  const isLeft = now !== null;

  useEffect(() => {
    if (!isLeft) return;
    // The shortcuts of the page under it are heard on the window: none gets
    // there. A button still answers to its keys by itself.
    const onKeyDown = (event: KeyboardEvent) => {
      const inCall = useCallStore.getState().status !== 'idle';
      if (inCall && CONTROL_KEYS.includes(event.key)) return;
      event.stopImmediatePropagation();
      if (event.key !== 'Tab') return;
      event.preventDefault();
      action.current?.querySelector('button')?.focus();
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      // Back to the Profile before: what came meanwhile was of the other.
      void queryClient.invalidateQueries();
      if (useCallStore.getState().status === 'idle') {
        realtimeService.startOver();
      }
    };
  }, [isLeft, queryClient]);

  if (!now) return null;

  const { signedIn, username, before } = now;
  const texts = signedIn
    ? {
        title: username
          ? t('auth.other_tab.switched_title', { username })
          : t('auth.other_tab.switching_title'),
        message: t('auth.other_tab.switched_message', { username: before }),
        action: username
          ? t('auth.other_tab.switched_action', { username })
          : t('auth.other_tab.switching_action'),
      }
    : {
        title: t('auth.other_tab.signed_out_title'),
        message: t('auth.other_tab.signed_out_message'),
        action: t('auth.other_tab.signed_out_action'),
      };
  return (
    <Dialog
      isOpen
      onClose={stay}
      hideCloseButton
      closeOnOverlayClick={false}
      ariaLabel={texts.title}
      maxWidth="sm"
      overlayClassName="z-9998!"
    >
      <div ref={action} className="flex flex-col gap-4 p-2 text-center">
        <h2 className="text-xl font-semibold text-white">{texts.title}</h2>
        <p className="text-sm leading-relaxed text-gray-300">{texts.message}</p>
        <Button
          onClick={() =>
            signedIn
              ? reloadAsNewProfile()
              : leaveSignedOut(undefined, signInPathFor(window.location))
          }
          variant="white"
          className="min-h-11 w-full"
        >
          {texts.action}
        </Button>
      </div>
    </Dialog>
  );
}
