import { clsx } from 'clsx';
import type { LucideIcon } from 'lucide-react';
import { Inbox } from 'lucide-react';
import { createContext, useContext } from 'react';

// The one card of a page list while it has no rows to show: as wide as what
// it says. The rows it draws while loading say nothing, so they have a width
// of their own.
export const ADMIN_PAGE_LIST_STATE =
  'mx-auto w-fit max-w-full has-data-skeleton:w-full has-data-skeleton:max-w-lg bg-white/5 border border-white/10 rounded-xl overflow-hidden';

// True inside a list that stands on the page with no pane around it: what
// it shows instead of rows is then drawn as that one card.
export const AdminPageListContext = createContext(false);

interface AdminEmptyStateProps {
  icon?: LucideIcon;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
  compact?: boolean;
}

// Flat empty state inside a pane (the pane is the box). In a list that stands
// on the page it draws the one card of an empty list itself.
// Supports left-aligned hint via className (e.g. split empty detail).
export function AdminEmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  className,
  compact = false,
}: AdminEmptyStateProps) {
  const onPage = useContext(AdminPageListContext);
  const isStart =
    typeof className === 'string' &&
    (className.includes('items-start') || className.includes('text-left'));

  const state = (
    <div
      className={clsx(
        'flex flex-col mx-auto max-w-xs w-fit',
        isStart
          ? 'items-start text-left'
          : 'items-center justify-center text-center',
        compact ? 'py-4 px-4 gap-1.5' : 'py-6 px-6 gap-2',
        className,
      )}
    >
      <div
        className={clsx(
          'rounded-lg flex items-center justify-center text-brand-primary-text/70 border border-brand-primary/15 bg-brand-primary/8',
          compact ? 'w-8 h-8' : 'w-10 h-10',
        )}
      >
        <Icon size={compact ? 14 : 18} />
      </div>
      <p className="text-xs font-semibold text-white/80">{title}</p>
      {description && (
        <p className="text-xs text-white/60 max-w-xs leading-snug">
          {description}
        </p>
      )}
      {action && <div className="mt-1 w-full sm:w-auto">{action}</div>}
    </div>
  );

  return onPage ? <div className={ADMIN_PAGE_LIST_STATE}>{state}</div> : state;
}
