import { useAudioPlayback } from '@livekit/components-react';
import { VolumeX } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Turns on the sound of a live the browser keeps silent. A browser plays no
 * sound on a page nobody has touched yet, as when a live is opened from a
 * link: the video room tells so, and this says it over the video. Any tap on
 * the screen turns the sound on, and then this goes. While there is sound it
 * draws nothing.
 *
 * It reads the room around it, so it goes inside `LiveKitRoom`.
 */
export default function LiveSoundPrompt() {
  const { t } = useTranslation();
  const { canPlayAudio, startAudio } = useAudioPlayback();

  // Heard on the page and not on the button alone: whoever taps the video,
  // or any other control, wants the sound too. The browser takes the end of a
  // touch as the person's leave to play sound; a phone may send no click for
  // a tap on the plain video, and a mouse or a keyboard sends nothing else.
  useEffect(() => {
    if (canPlayAudio) return;
    const start = () => {
      // Refused again, as when the touch was a scroll: it stays on screen.
      startAudio().catch(() => {});
    };
    document.addEventListener('touchend', start);
    document.addEventListener('click', start);
    return () => {
      document.removeEventListener('touchend', start);
      document.removeEventListener('click', start);
    };
  }, [canPlayAudio, startAudio]);

  if (canPlayAudio) return null;
  return (
    // No handler of its own: a press on it is one of the taps heard above.
    <button
      type="button"
      className="pointer-events-auto absolute top-[45%] left-1/2 z-50 flex min-h-12 -translate-x-1/2 -translate-y-1/2 items-center gap-2 whitespace-nowrap rounded-full bg-white px-5 text-sm font-semibold text-black shadow-[0_4px_24px_rgba(0,0,0,0.45)] transition-transform active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-black"
    >
      <VolumeX className="h-5 w-5 shrink-0" aria-hidden />
      {t('live.sound_on')}
    </button>
  );
}
