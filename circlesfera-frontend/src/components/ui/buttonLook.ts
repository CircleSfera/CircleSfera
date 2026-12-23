export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'danger'
  | 'ghost'
  | 'outline'
  | 'success'
  | 'warning'
  // Over a photo or a video, whatever its colours.
  | 'glass';

// An action, or a round one with only an icon.
export type ButtonSize = 'action' | 'icon';

const BASE =
  'inline-flex items-center justify-center rounded-xl font-semibold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base disabled:opacity-50 disabled:pointer-events-none cursor-pointer select-none';

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'brand-fill text-white border border-brand-primary/30 shadow-[0_4px_16px_-2px_rgba(var(--brand-primary-rgb),0.45),inset_0_1px_0_rgba(255,255,255,0.18)] focus-visible:ring-brand-primary/60',
  secondary:
    'bg-white/10 text-white hover:bg-white/18 focus-visible:ring-white/30 border border-white/8',
  danger:
    'bg-brand-secondary/10 text-brand-secondary hover:bg-brand-secondary/20 border border-brand-secondary/20 focus-visible:ring-brand-secondary/60',
  ghost:
    'bg-transparent text-white/80 hover:text-white hover:bg-white/6 focus-visible:ring-white/20',
  outline:
    'bg-transparent text-white border border-white/12 hover:bg-white/6 focus-visible:ring-white/20',
  success:
    'bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500 hover:text-white border border-emerald-500/20 focus-visible:ring-emerald-500/60',
  warning:
    'bg-brand-accent/10 text-brand-accent hover:bg-brand-accent hover:text-black border border-brand-accent/20 focus-visible:ring-brand-accent/60',
  glass:
    'bg-black/60 text-white border border-white/20 backdrop-blur-xl hover:bg-black/75 focus-visible:ring-white/40',
};

const SIZES: Record<ButtonSize, string> = {
  // A long label takes a second line, not a taller button.
  action: 'h-12 px-5 text-center text-sm leading-tight gap-2',
  icon: 'h-11 w-11 shrink-0',
};

/**
 * The look of an action, for the shared button and for a link that is drawn
 * as one. Every action has the same height, that of a box to write in, so
 * both line up. The main one is told by its variant, never by its size.
 */
export function buttonLook(
  variant: ButtonVariant = 'primary',
  size: ButtonSize = 'action',
): string {
  return `${BASE} ${VARIANTS[variant]} ${SIZES[size]}`;
}
