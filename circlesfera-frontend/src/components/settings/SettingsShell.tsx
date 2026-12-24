import { ArrowLeft } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink } from 'react-router-dom';
import { useExperimentStore } from '../../stores/useExperimentStore';
import {
  findSettingsNavItem,
  type SettingsSectionId,
  visibleSettingsNavGroups,
} from './settingsNav';

import { SettingsPageTitle } from './settingsPageTitle';

interface SettingsShellProps {
  section: SettingsSectionId | null;
  children: React.ReactNode;
}

export default function SettingsShell({
  section,
  children,
}: SettingsShellProps) {
  const { t } = useTranslation();
  const mainRef = useRef<HTMLDivElement>(null);
  const flags = useExperimentStore((state) => state.flags);
  const navGroups = visibleSettingsNavGroups(flags);
  const navItem = section ? findSettingsNavItem(section) : null;
  const title = navItem ? t(navItem.labelKey) : t('settings.hub.title');
  const isHub = section === null;

  // Focus main when navigating between hub index and sections (a11y).
  // biome-ignore lint/correctness/useExhaustiveDependencies: section is the intentional trigger
  useEffect(() => {
    mainRef.current?.focus({ preventScroll: true });
  }, [section]);

  return (
    <div className="min-h-dvh pb-[calc(var(--nav-bottom-height)+env(safe-area-inset-bottom,0px)+1rem)] md:pb-12 pt-2 md:pt-6">
      <div
        data-testid="settings-column"
        className={`px-4 md:px-6 ${isHub ? 'max-w-md mx-auto' : 'max-w-3xl mx-auto'}`}
      >
        {/* Page header */}
        <div className="mb-4 md:mb-6 flex items-center gap-3">
          {section ? (
            <Link
              to="/accounts"
              className="flex items-center justify-center w-11 h-11 rounded-xl bg-white/5 border border-white/10 text-white/80 hover:text-white shrink-0"
              aria-label={t('settings.hub.back')}
            >
              <ArrowLeft size={20} />
            </Link>
          ) : null}
          <div className="min-w-0">
            <h1 className="text-xl font-semibold text-white tracking-tight truncate">
              {title}
            </h1>
            {!section && (
              <p className="text-sm text-white/60 mt-0.5">
                {t('settings.hub.subtitle')}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-col md:flex-row gap-6 md:gap-8">
          {/* Desktop sidebar — only on section pages */}
          {!isHub && (
            <nav
              aria-label={t('settings.hub.nav_label')}
              className="hidden md:block w-56 shrink-0"
            >
              {/* Taller than the window, it scrolls by itself. */}
              <div className="sticky top-6 max-h-[calc(100dvh-3rem)] overflow-y-auto no-scrollbar space-y-5">
                {navGroups.map((group) => (
                  <div key={group.id}>
                    <p className="text-xs font-semibold text-white/60 mb-1.5 px-2">
                      {t(group.labelKey)}
                    </p>
                    <ul className="space-y-0.5">
                      {group.items.map((item) => {
                        const Icon = item.icon;
                        return (
                          <li key={item.id}>
                            <NavLink
                              to={`/accounts/${item.id}`}
                              className={({ isActive }) =>
                                `flex items-center gap-2.5 px-2.5 py-2 min-h-11 rounded-lg text-sm transition-colors ${
                                  isActive
                                    ? 'bg-brand-primary/15 text-white font-medium'
                                    : 'text-white/60 hover:text-white hover:bg-white/5'
                                }`
                              }
                            >
                              {({ isActive }) => (
                                <>
                                  <Icon
                                    size={18}
                                    className={
                                      isActive
                                        ? 'text-brand-primary-text'
                                        : 'text-white/60'
                                    }
                                    aria-hidden
                                  />
                                  <span className="truncate">
                                    {t(item.labelKey)}
                                  </span>
                                </>
                              )}
                            </NavLink>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            </nav>
          )}

          <div
            ref={mainRef}
            tabIndex={-1}
            id="settings-main"
            className="flex-1 min-w-0 outline-none"
          >
            <SettingsPageTitle.Provider value={section ? title : null}>
              {children}
            </SettingsPageTitle.Provider>
          </div>
        </div>
      </div>
    </div>
  );
}
