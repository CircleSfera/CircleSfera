import type { ReactNode } from 'react';
import { PAGE_TITLE } from './titles';

interface MarketingPageHeaderProps {
  title: ReactNode;
  description?: string;
  className?: string;
  /** On a desktop, beside what the page holds instead of over it. */
  beside?: boolean;
}

/** The top of a public page: its title in large words and one line under it. */
export function MarketingPageHeader({
  title,
  description,
  className,
  beside = false,
}: MarketingPageHeaderProps) {
  return (
    <header
      className={`text-center ${beside ? 'lg:text-left' : ''} ${className ?? ''}`}
    >
      <h1
        className={`mx-auto max-w-3xl ${beside ? 'lg:mx-0' : ''} ${PAGE_TITLE}`}
      >
        {title}
      </h1>
      {description && (
        <p
          className={`mx-auto mt-5 max-w-xl text-balance text-lg leading-relaxed text-white/80 sm:text-xl ${beside ? 'lg:mx-0' : ''}`}
        >
          {description}
        </p>
      )}
    </header>
  );
}
