import { Clapperboard, Home, PlusSquare, Search, User } from 'lucide-react';
import { useTranslation } from 'react-i18next';

const ITEMS = [
  { icon: Home, key: 'home' },
  { icon: Search, key: 'search' },
  { icon: PlusSquare, key: 'create' },
  { icon: Clapperboard, key: 'frames' },
  { icon: User, key: 'profile' },
] as const;

/** The app's own bar, on the destination the screen is of. */
export function PhoneNav({ current }: { current?: 'home' | 'frames' }) {
  const { t } = useTranslation();
  return (
    <>
      {/* The page ends behind the bar, as in the app. */}
      <div className="absolute inset-x-0 bottom-0 z-10 h-24 bg-linear-to-b from-transparent to-surface-base to-55%" />
      <div className="bottom-nav-glass absolute inset-x-3 bottom-2 z-20 flex h-14 items-center justify-around rounded-full px-1.5">
        {ITEMS.map(({ icon: Icon, key }) => {
          const active = key === current;
          return (
            <span
              key={key}
              className={`flex h-11 min-w-15 flex-col items-center justify-center gap-0.5 rounded-full px-2 ${active ? 'bottom-nav-glass-pill text-white' : 'text-white/80'}`}
            >
              <Icon className="h-5.5 w-5.5" strokeWidth={active ? 2.5 : 1.8} />
              <span
                className={`whitespace-nowrap text-xs leading-none ${active ? 'font-semibold' : 'font-medium'}`}
              >
                {t(`nav.${key}`)}
              </span>
            </span>
          );
        })}
      </div>
    </>
  );
}
