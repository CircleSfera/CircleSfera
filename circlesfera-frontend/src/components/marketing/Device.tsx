import { BatteryFull, Signal, Wifi } from 'lucide-react';
import type { ReactNode } from 'react';

/** A phone: metal edge, side buttons, the camera pill and the status bar. */
export function Device({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`relative ${className}`}>
      <span className="absolute -left-0.5 top-28 h-8 w-1 rounded-l-sm bg-white/20" />
      <span className="absolute -left-0.5 top-40 h-14 w-1 rounded-l-sm bg-white/20" />
      <span className="absolute -right-0.5 top-36 h-20 w-1 rounded-r-sm bg-white/20" />
      <div className="relative rounded-[52px] bg-linear-to-b from-white/35 via-white/10 to-white/25 p-0.5 shadow-2xl shadow-black/70">
        <div className="rounded-[50px] bg-black p-2">
          <div className="relative overflow-hidden rounded-[42px] bg-black">
            <div className="relative z-20 flex h-10 items-center justify-between px-6 text-xs font-semibold text-white">
              <span>9:41</span>
              <span className="absolute left-1/2 top-2 h-6 w-20 -translate-x-1/2 rounded-full bg-black ring-1 ring-white/10" />
              <span className="flex items-center gap-1">
                <Signal size={14} />
                <Wifi size={14} />
                <BatteryFull size={18} />
              </span>
            </div>
            {children}
            <div className="flex h-5 items-center justify-center bg-black">
              <span className="h-1 w-28 rounded-full bg-white/70" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
