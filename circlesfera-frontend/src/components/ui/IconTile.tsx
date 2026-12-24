import type { LucideIcon } from 'lucide-react';

const SIZES = {
  sm: { tile: 'h-10 w-10 rounded-md', icon: 20 },
  md: { tile: 'h-12 w-12 rounded-lg', icon: 24 },
} as const;

/** An icon in the violet tile the app uses to head a card or a list row. */
export function IconTile({
  icon: Icon,
  size = 'md',
  className = '',
}: {
  icon: LucideIcon;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const { tile, icon } = SIZES[size];
  return (
    <span
      aria-hidden
      className={`icon-tile inline-flex shrink-0 items-center justify-center ${tile} ${className}`}
    >
      <Icon size={icon} strokeWidth={1.75} />
    </span>
  );
}
