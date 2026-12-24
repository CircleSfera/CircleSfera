import { POSTS_IN_SEARCH_ENGINES_IN_FORCE_FROM } from '@circlesfera/shared';
import {
  AtSign,
  Bot,
  Clock,
  Cookie,
  Database,
  FileText,
  Share2,
  UserCheck,
  Zap,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { inForceFrom, legalTextsDay } from '../components/legal/legalTextsDate';
import { LegalDocumentLayout } from '../components/marketing';

const SECTIONS = [
  { id: 'controller', icon: AtSign },
  { id: 'data', icon: Database },
  { id: 'purposes', icon: Zap },
  { id: 'automated-decisions', icon: Bot },
  { id: 'recipients', icon: Share2 },
  { id: 'retention', icon: Clock },
  { id: 'rights', icon: UserCheck },
  { id: 'cookies', icon: Cookie },
  { id: 'changes', icon: FileText },
];

/**
 * What search engines and shared links show of a public profile and its
 * posts, at the end of section 5. Before the day it is in force, it is
 * announced: marked apart, under the day it applies from; from that day on,
 * it is part of section 5, whatever later version of the texts is announced.
 */
function SearchEnginesParagraph() {
  const { t, i18n } = useTranslation();
  const text = t('legal.privacy.sections.s5_search_engines');

  if (inForceFrom(POSTS_IN_SEARCH_ENGINES_IN_FORCE_FROM)) {
    return (
      <p className="mt-4 max-w-prose text-base leading-relaxed text-white/80">
        {text}
      </p>
    );
  }

  return (
    <div className="mt-5 max-w-prose rounded-2xl border border-brand-primary/25 bg-brand-primary/8 p-4">
      <p className="text-sm font-semibold text-brand-primary-text">
        {t('legal.privacy.announced_from', {
          date: legalTextsDay(
            POSTS_IN_SEARCH_ENGINES_IN_FORCE_FROM,
            i18n.language,
          ),
        })}
      </p>
      <p className="mt-2 text-base leading-relaxed text-white/80">{text}</p>
    </div>
  );
}

export default function PrivacyPolicy() {
  const { t } = useTranslation();

  const sections = SECTIONS.map(({ id, icon }, index) => ({
    id,
    icon,
    title: t(`legal.privacy.sections.s${index + 1}_title`),
    content: t(`legal.privacy.sections.s${index + 1}_content`),
    extra: id === 'recipients' ? <SearchEnginesParagraph /> : undefined,
  }));

  return (
    <LegalDocumentLayout
      seoTitle={t('legal.privacy.title')}
      headerTitle={t('legal.privacy.header_title')}
      badgeKey="legal.badges.privacy_hub"
      quoteKey="legal.quotes.privacy"
      sections={sections}
    />
  );
}
