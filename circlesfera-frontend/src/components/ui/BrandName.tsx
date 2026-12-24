import logoSrc from '../../assets/logo.png';

const SIZES = {
  /** Bars at the top and the foot of a page. */
  sm: { gap: 'gap-2', logo: 'h-6', name: 'text-base' },
  /** On its own at the top of a screen. */
  lg: { gap: 'gap-3', logo: 'h-9', name: 'text-3xl' },
} as const;

/**
 * The logo with the name beside it, written the same way on every screen:
 * the weight, the spacing and the silver tone come from `brand-wordmark`.
 */
export function BrandName({
  size = 'sm',
  className = '',
}: {
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const { gap, logo, name } = SIZES[size];
  return (
    <span className={`inline-flex items-center ${gap} ${className}`}>
      <img src={logoSrc} alt="" className={`${logo} w-auto object-contain`} />
      <span className={`brand-wordmark ${name}`}>CircleSfera</span>
    </span>
  );
}
