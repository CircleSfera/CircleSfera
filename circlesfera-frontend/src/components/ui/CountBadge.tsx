interface CountBadgeProps {
  count: number;
  // Where it stands: over the corner of an icon, or at the end of a row.
  className?: string;
}

/** How many things wait to be seen. Nothing is drawn when there are none. */
export function CountBadge({ count, className = '' }: CountBadgeProps) {
  if (count <= 0) return null;

  return (
    <span
      className={`h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-xs font-bold leading-none text-white tabular-nums ${className || 'flex'}`}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}
