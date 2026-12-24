import type { ReactNode } from 'react';

interface MarketingPageHeaderProps {
  title: ReactNode;
  description?: string;
  className?: string;
}

/** The top of a public page: its title in large words and one line under it. */
export function MarketingPageHeader({
  title,
  description,
  className,
}: MarketingPageHeaderProps) {
  return (
    <header className={className}>
      <h1 className="max-w-4xl text-balance text-5xl font-black leading-none tracking-tighter text-white sm:text-6xl lg:text-7xl">
        {title}
      </h1>
      {description && (
        <p className="mt-5 max-w-2xl text-pretty text-lg leading-relaxed text-white/80 sm:text-xl">
          {description}
        </p>
      )}
    </header>
  );
}
