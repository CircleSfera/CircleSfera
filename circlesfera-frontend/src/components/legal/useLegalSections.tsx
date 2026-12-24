import { LEGAL_TEXTS_IN_FORCE_FROM } from '@circlesfera/shared';
import type { LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LegalSection } from '../marketing/LegalDocumentLayout';
import { legalTextsDay, legalTextsInForce } from './legalTextsDate';

/**
 * The sections of one of the texts people accept (legal.<text>.sections).
 *
 * A change of them is announced before it applies: until that day a section
 * keeps its words, followed by what will change (legal.<text>.changes) under
 * the day it applies from; from that day on it shows its new words
 * (legal.<text>.next). A section that does not change is in neither.
 */
export function useLegalSections(
  text: 'privacy' | 'terms' | 'community',
  sections: readonly { id: string; icon: LucideIcon }[],
): LegalSection[] {
  const { t, i18n } = useTranslation();
  const inForce = legalTextsInForce();

  return sections.map(({ id, icon }, index) => {
    const number = `s${index + 1}`;
    const words = (part: 'title' | 'content') => {
      const next = `legal.${text}.next.${number}_${part}`;
      return inForce && i18n.exists(next)
        ? t(next)
        : t(`legal.${text}.sections.${number}_${part}`);
    };
    const change = `legal.${text}.changes.${number}`;

    return {
      id,
      icon,
      title: words('title'),
      content: words('content'),
      extra:
        !inForce && i18n.exists(change) ? (
          <AnnouncedChange text={t(change)} />
        ) : undefined,
    };
  });
}

function AnnouncedChange({ text }: { text: string }) {
  const { t, i18n } = useTranslation();
  return (
    <div className="mt-5 max-w-prose border-l-2 border-brand-primary/50 pl-4">
      <p className="text-sm font-semibold text-brand-primary-text">
        {t('legal.announced_from', {
          date: legalTextsDay(LEGAL_TEXTS_IN_FORCE_FROM, i18n.language),
        })}
      </p>
      <p className="mt-2 whitespace-pre-line text-base leading-relaxed text-white/80">
        {text}
      </p>
    </div>
  );
}
