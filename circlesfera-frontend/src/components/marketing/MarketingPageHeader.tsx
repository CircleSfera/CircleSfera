import type { ReactNode } from 'react';
import { PAGE_TITLE } from './titles';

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
    <header className={`text-center ${className ?? ''}`}>
      <h1 className={`mx-auto max-w-3xl ${PAGE_TITLE}`}>{title}</h1>
      {description && (
        <p className="mx-auto mt-5 max-w-xl text-balance text-lg leading-relaxed text-white/80 sm:text-xl">
          {description}
        </p>
      )}
    </header>
  );
}
