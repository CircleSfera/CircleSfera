import { useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { Search, User } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { adminApi } from '../../services';
import { useAdminAuthStore } from '../../stores/adminAuthStore';
import { queryKeys } from '../../utils/queryKeys';
import { Dialog } from '../ui/Dialog';
import {
  type AdminTab,
  adminTabPath,
  canOpenTab as canOpenStaffTab,
  currentStaffSite,
  findAdminNavItem,
  navItemsFor,
} from './adminNav';

const QUICK_ACTION_TABS: AdminTab[] = [
  'appeals',
  'spam-review',
  'reports',
  'moderation',
  'monetization',
];

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
}

interface PaletteResult {
  id: string;
  title: string;
  icon: React.ReactNode;
  action: () => void;
  searchable: string;
}

export function CommandPalette({ isOpen, onClose }: CommandPaletteProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const hasPermission = useAdminAuthStore((s) => s.hasPermission);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [isOpen]);

  const { data: usersData } = useQuery({
    queryKey: queryKeys.admin('search', query),
    queryFn: () => adminApi.getUsers(1, 5, query).then((res) => res.data.data),
    enabled: isOpen && query.trim().length > 1 && hasPermission('users.read'),
  });

  const canOpenTab = useCallback(
    (tabId: AdminTab) => canOpenStaffTab(hasPermission, tabId),
    [hasPermission],
  );

  const quickActionResults = useMemo(
    () =>
      QUICK_ACTION_TABS.map((tabId) => {
        const item = findAdminNavItem(tabId);
        if (!item || !canOpenTab(tabId)) return null;
        return {
          id: `quick-${item.id}`,
          title: t('admin.cmd.quick_action', { section: t(item.labelKey) }),
          icon: <item.icon size={16} />,
          action: () => {
            navigate(adminTabPath(item.id));
            onClose();
          },
          searchable: `${t(item.labelKey)} ${item.id} quick`,
        };
      }).filter(Boolean) as PaletteResult[],
    [canOpenTab, navigate, onClose, t],
  );

  const navResults = useMemo(
    () =>
      navItemsFor(currentStaffSite())
        .filter(
          (item) => !QUICK_ACTION_TABS.includes(item.id) && canOpenTab(item.id),
        )
        .map((item) => ({
          id: `nav-${item.id}`,
          title: t('admin.cmd.go_to', { section: t(item.labelKey) }),
          icon: <item.icon size={16} />,
          action: () => {
            navigate(adminTabPath(item.id));
            onClose();
          },
          searchable: `${t(item.labelKey)} ${item.id}`,
        })),
    [canOpenTab, navigate, onClose, t],
  );

  const userResults = useMemo(
    () =>
      (usersData || []).map((u) => ({
        id: `user-${u.id}`,
        title: t('admin.cmd.user_result', {
          username: u.profile?.username || t('admin.cmd.no_username'),
          name: u.profile?.fullName || u.email,
        }),
        icon: <User size={16} className="text-brand-primary-text" />,
        action: () => {
          navigate(
            adminTabPath('users', `?userId=${encodeURIComponent(u.id)}`),
          );
          onClose();
        },
        searchable: `${u.profile?.username || ''} ${u.email}`,
      })),
    [usersData, navigate, onClose, t],
  );

  const results = useMemo(() => {
    const all = [...quickActionResults, ...navResults, ...userResults];
    if (!query) {
      return all.filter(
        (r) => r.id.startsWith('quick-') || r.id.startsWith('nav-'),
      );
    }
    const q = query.toLowerCase();
    return all.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.searchable.toLowerCase().includes(q),
    );
  }, [query, quickActionResults, navResults, userResults]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional reset on query/result size change
  useEffect(() => {
    setActiveIndex(0);
  }, [query, results.length]);

  const runActive = useCallback(() => {
    const item = results[activeIndex];
    if (item) item.action();
  }, [results, activeIndex]);

  const onListKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, Math.max(results.length - 1, 0)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      runActive();
    }
  };

  const activeId = results[activeIndex]?.id;

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="lg"
      placement="top"
      overlayClassName="z-[100]"
      ariaLabel={t('admin.search')}
      className="overflow-hidden"
    >
      <div className="-mx-4 -mt-4 -mb-4">
        <div className="flex items-center px-4 py-3 pr-14 border-b border-white/5">
          <Search
            size={20}
            className="text-white/80 mr-3 shrink-0"
            aria-hidden
          />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onListKeyDown}
            placeholder={t(
              hasPermission('users.read')
                ? 'admin.search_people_placeholder'
                : 'admin.search_placeholder',
            )}
            className="flex-1 min-w-0 min-h-12 bg-transparent border-none text-white focus:ring-0 outline-none placeholder:text-white/50 text-base"
            aria-autocomplete="list"
            aria-controls="admin-cmd-listbox"
            aria-activedescendant={activeId}
            role="combobox"
            aria-expanded={true}
          />
        </div>

        <div
          id="admin-cmd-listbox"
          role="listbox"
          className="max-h-[60vh] overflow-y-auto p-2"
        >
          {query.length > 0 && results.length === 0 ? (
            <div className="p-4 text-center text-white/60 text-sm">
              {t('admin.cmd.no_results', {
                query,
              })}
            </div>
          ) : (
            <div className="space-y-0.5">
              {results.map((result, index) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={index === activeIndex}
                  id={result.id}
                  key={result.id}
                  onClick={result.action}
                  onMouseEnter={() => setActiveIndex(index)}
                  className={clsx(
                    'w-full flex items-center px-3 py-3 rounded-lg text-white/80 text-left min-h-11',
                    index === activeIndex
                      ? 'bg-brand-primary/15 text-brand-primary-text'
                      : 'hover:bg-white/5',
                  )}
                >
                  <div
                    className={clsx(
                      'w-9 h-9 rounded-lg flex items-center justify-center mr-3 shrink-0',
                      index === activeIndex
                        ? 'bg-brand-primary/20'
                        : 'bg-white/5',
                    )}
                  >
                    {result.icon}
                  </div>
                  <span className="font-medium text-sm truncate">
                    {result.title}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
