import { Bell, MessageCircle } from 'lucide-react';
import { BrandName } from '../../ui/BrandName';
import { PhoneStatusBar } from '../LandingPhone';

/** The app's own bar at the top of a phone, under the clock. */
export function PhoneTopBar() {
  return (
    <div className="relative z-10 shrink-0 border-b border-white/7 bg-surface-base">
      <PhoneStatusBar />
      <div className="flex h-13 items-center justify-between px-4">
        <span className="w-11" />
        <BrandName />
        <span className="flex gap-1 text-white/80">
          <span className="flex h-11 w-11 items-center justify-center">
            <Bell className="h-5 w-5" strokeWidth={1.8} />
          </span>
          <span className="flex h-11 w-11 items-center justify-center">
            <MessageCircle className="h-5 w-5" strokeWidth={1.8} />
          </span>
        </span>
      </div>
    </div>
  );
}
