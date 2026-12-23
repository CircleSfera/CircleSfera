import { type ReactNode, useContext } from 'react';
import { Card } from '../ui';
import { SettingsPageTitle } from './settingsPageTitle';

interface SettingsSectionProps {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
  // When false, children render without a Card wrapper.
  card?: boolean;
}

export default function SettingsSection({
  title,
  description,
  children,
  className = '',
  card = true,
}: SettingsSectionProps) {
  // Still there for a screen reader, which goes from heading to heading.
  const isPageTitle = useContext(SettingsPageTitle) === title;

  return (
    <section className={`space-y-3 ${className}`}>
      <div>
        <h2
          className={
            isPageTitle
              ? 'sr-only'
              : 'text-lg font-semibold text-white tracking-tight'
          }
        >
          {title}
        </h2>
        {description ? (
          <p className="text-xs text-white/60 mt-1 leading-relaxed">
            {description}
          </p>
        ) : null}
      </div>
      {card ? (
        <Card variant="glass" className="divide-y divide-white/5">
          {children}
        </Card>
      ) : (
        children
      )}
    </section>
  );
}
