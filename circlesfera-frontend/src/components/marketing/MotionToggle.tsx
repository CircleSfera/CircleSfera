import { Pause, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { Button } from '../ui';

export const useMotionPause = create<{ paused: boolean; toggle: () => void }>(
  (set) => ({
    paused: false,
    toggle: () => set(({ paused }) => ({ paused: !paused })),
  }),
);

/** Stops the screens that move by themselves, and lets them go on. */
export function MotionToggle({ className = '' }: { className?: string }) {
  const { t } = useTranslation();
  const { paused, toggle } = useMotionPause();
  const label = t(paused ? 'landing.motion.play' : 'landing.motion.pause');
  const Icon = paused ? Play : Pause;
  return (
    // With less motion asked for nothing moves, so there is nothing to stop.
    <div className={`motion-reduce:hidden ${className}`}>
      <Button
        variant="ghost"
        size="icon"
        onClick={toggle}
        aria-label={label}
        title={label}
      >
        <Icon size={20} aria-hidden />
      </Button>
    </div>
  );
}
