import { BatteryMedium, Signal, Wifi } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';

/**
 * A phone with a screen of the app drawn inside. Everything in it is measured
 * against the phone, so the drawing keeps its proportions at any width.
 * `measure` is the width, in points, of the phone it stands for: a smaller one
 * shows the same screen larger. By default the screen is the 390 points of a
 * phone, plus its edges.
 */
export function LandingPhone({
  children,
  measure = 406,
  className = '',
}: {
  children: ReactNode;
  measure?: number;
  className?: string;
}) {
  return (
    <div aria-hidden className={`landing-phone ${className}`}>
      <div
        className="landing-phone-body"
        style={{ '--phone-parts': measure } as CSSProperties}
      >
        <div className="landing-phone-screen">{children}</div>
      </div>
    </div>
  );
}

/** The line of the clock, at the top of every screen. */
export function PhoneStatusBar() {
  return (
    <div className="relative z-20 flex h-11 shrink-0 items-center justify-between px-7 text-sm font-semibold text-white">
      <span className="tabular-nums">9:41</span>
      <span className="absolute left-1/2 top-3 h-6 w-20 -translate-x-1/2 rounded-full bg-black" />
      <span className="flex items-center gap-1.5">
        <Signal className="h-4 w-4" />
        <Wifi className="h-4 w-4" />
        <BatteryMedium className="h-5 w-5" />
      </span>
    </div>
  );
}
