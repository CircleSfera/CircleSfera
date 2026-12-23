import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BarChart3,
  Clapperboard,
  Home,
  PlusSquare,
  Search,
  User,
  Wand2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router-dom';
import { useAuthStore } from '../../stores/authStore';
import { useUIStore } from '../../stores/uiStore';
import { hasCreatorTools } from '../../utils/creatorTools';
import { CountBadge } from '../ui/CountBadge';

// A capsule of glass, whole, a little above the bottom edge. Under it the
// page ends: a floor of the page's own colour rises behind the capsule, so
// the content fades out there and nothing of it shows beneath. The page keeps
// var(--nav-bottom-height) + safe-area-inset-bottom free at its end.
// Strictly 5 core items max, each a touch target of 44 px.
export default function BottomNav() {
  const location = useLocation();
  const path = location.pathname;
  const profile = useAuthStore((state) => state.profile);
  const isCreatorModeActive = useAuthStore(
    (state) => state.isCreatorModeActive,
  );
  const openCreateMenu = useUIStore((state) => state.openCreateMenu);
  const { t } = useTranslation();

  // Haptics.impact() returns a promise that rejects where the platform has no
  // vibration API (e.g. iOS Safari on the web); a try/catch around the
  // un-awaited call never saw it, so it surfaced as an unhandled rejection.
  const triggerHaptic = () => {
    void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
  };

  const profileUrl = profile?.username ? `/${profile.username}` : '/';
  const isProfileActive = profile?.username && path === `/${profile.username}`;

  const consumerNavItems = [
    { icon: Home, label: t('nav.home'), to: '/', badge: 0 },
    { icon: Search, label: t('nav.search'), to: '/explore', badge: 0 },
    {
      icon: PlusSquare,
      label: t('nav.create'),
      onClick: openCreateMenu,
      badge: 0,
    },
    { icon: Clapperboard, label: t('nav.frames'), to: '/frames', badge: 0 },
    { icon: User, label: t('nav.profile'), to: profileUrl, badge: 0 },
  ];

  const creatorNavItems = [
    { icon: Home, label: t('nav.home'), to: '/', badge: 0 },
    { icon: Wand2, label: t('nav.studio'), to: '/edits', badge: 0 },
    {
      icon: PlusSquare,
      label: t('nav.create'),
      onClick: openCreateMenu,
      badge: 0,
    },
    {
      icon: BarChart3,
      label: t('nav.creator_studio'),
      to: '/creator',
      badge: 0,
    },
    { icon: User, label: t('nav.profile'), to: profileUrl, badge: 0 },
  ];

  // Creator entries only for the accounts that have creator tools, whatever
  // the saved mode says: an account can go back to personal with it on.
  const navItems =
    isCreatorModeActive && hasCreatorTools(profile?.accountType)
      ? creatorNavItems
      : consumerNavItems;

  return (
    <>
      <div aria-hidden className="md:hidden bottom-nav-floor" />
      <nav
        aria-label={t('nav.mobile')}
        className="md:hidden fixed left-3 right-3 z-50 rounded-full bottom-nav-glass"
        style={{
          bottom:
            'calc(env(safe-area-inset-bottom, 0px) + var(--nav-bottom-gap))',
          height: 'var(--nav-bottom-bar-height)',
        }}
      >
        <div className="flex items-center justify-around w-full h-full px-1.5">
          {navItems.map((item) => {
            const isActive =
              item.label === t('nav.profile')
                ? isProfileActive
                : item.to
                  ? path === item.to ||
                    (item.to !== '/' && path.startsWith(item.to))
                  : false;

            const content = (
              <motion.div
                className={`flex flex-col items-center justify-center gap-0.5 relative px-2 ${
                  isActive ? 'text-white' : 'text-white/80'
                }`}
                style={{ minWidth: 60, minHeight: 44 }}
                whileTap={{ scale: 0.92 }}
              >
                {/* The destination the person is on: a pill of lighter glass
                  that slides from one destination to the next. */}
                <AnimatePresence>
                  {isActive && (
                    <motion.div
                      key="active-pill"
                      layoutId="activeBottomNavPill"
                      className="absolute inset-0 rounded-full bottom-nav-glass-pill"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{
                        type: 'spring',
                        stiffness: 500,
                        damping: 38,
                      }}
                    />
                  )}
                </AnimatePresence>

                {/* Icon — 22px navigation size */}
                <item.icon
                  size={22}
                  strokeWidth={isActive ? 2.5 : 1.8}
                  className="relative z-10"
                />

                {/* Label — always visible for native feel */}
                <span
                  className={`relative z-10 text-xs leading-none ${
                    isActive ? 'font-semibold' : 'font-medium'
                  }`}
                >
                  {item.label}
                </span>

                {/* Notification badge */}
                <CountBadge
                  count={item.badge}
                  className="absolute -top-0.5 right-0 flex"
                />
              </motion.div>
            );

            if (item.onClick) {
              return (
                <button
                  type="button"
                  key={item.label}
                  onClick={() => {
                    triggerHaptic();
                    item.onClick?.();
                  }}
                  className="relative focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60 rounded-full"
                  aria-label={item.label}
                >
                  {content}
                </button>
              );
            }

            return (
              <Link
                key={item.label}
                to={item.to!}
                onClick={triggerHaptic}
                className="relative focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60 rounded-full"
                aria-label={item.label}
                aria-current={isActive ? 'page' : undefined}
              >
                {content}
              </Link>
            );
          })}
        </div>
      </nav>
    </>
  );
}
