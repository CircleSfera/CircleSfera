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
import { BUTTON_FIT } from '../ui/buttonWidth';
import { Dialog } from '../ui/Dialog';

const stay = () => {};
const CALL = '[data-call-ui]';
const BUTTONS = 'button:not([disabled]), input:not([disabled]), [tabindex="0"]';

/** Goes from one button of the call to the next, and to no other thing. */
function moveWithinCall(isBackwards: boolean) {
  const buttons = [
    ...document.querySelectorAll<HTMLElement>(
      BUTTONS.split(', ')
        .map((button) => `${CALL} ${button}`)
        .join(', '),
    ),
  ];
  const at = buttons.indexOf(document.activeElement as HTMLElement);
  const next = isBackwards ? (at <= 0 ? buttons.length : at) - 1 : at + 1;
  buttons[next % buttons.length]?.focus();
}

/**
 * Stops what plays on the page, and what would start to, but for a call.
 * Returns the function that lets it go on.
 */
function hushPage(): () => void {
  const hushed: HTMLMediaElement[] = [];
  const hush = (media: HTMLMediaElement) => {
    if (media.paused || media.closest(CALL)) return;
    media.pause();
    hushed.push(media);
  };
  const onPlay = ({ target }: Event) => {
    if (target instanceof HTMLMediaElement) hush(target);
  };
  document.querySelectorAll<HTMLMediaElement>('video, audio').forEach(hush);
  document.addEventListener('play', onPlay, { capture: true });
  return () => {
    document.removeEventListener('play', onPlay, { capture: true });
    for (const media of new Set(hushed)) {
      if (media.isConnected) media.play().catch(() => {});
    }
  };
}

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
  const inCall = useCallStore((state) => state.status !== 'idle');

  useEffect(() => {
    if (!isLeft) return;
    // The shortcuts of the page under it are heard on the window: none gets
    // there. A button still answers to its keys by itself.
    const onKeyDown = (event: KeyboardEvent) => {
      event.stopImmediatePropagation();
      const isTab = event.key === 'Tab';
      const focused = document.activeElement;
      if (useCallStore.getState().status !== 'idle') {
        // Only what is of the call is pressed.
        if (isTab || !focused?.closest(CALL)) event.preventDefault();
        if (isTab) moveWithinCall(event.shiftKey);
        return;
      }
      if (!isTab) return;
      event.preventDefault();
      action.current?.querySelector('button')?.focus();
    };
    const letPlay = hushPage();
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      letPlay();
      // Back to the Profile before: what came meanwhile was of the other.
      void queryClient.invalidateQueries();
      if (useCallStore.getState().status === 'idle') {
        realtimeService.startOver();
      }
    };
  }, [isLeft, queryClient]);

  if (!now) return null;
  // Said once the call is over: its button would end it.
  if (inCall) return <div className="fixed inset-0 z-9998 bg-black" />;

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
        <p className="text-sm leading-relaxed text-white/80">{texts.message}</p>
        <Button
          onClick={() =>
            signedIn
              ? reloadAsNewProfile()
              : leaveSignedOut(undefined, signInPathFor(window.location))
          }
          variant="primary"
          className={`self-center ${BUTTON_FIT}`}
        >
          {texts.action}
        </Button>
      </div>
    </Dialog>
  );
}
