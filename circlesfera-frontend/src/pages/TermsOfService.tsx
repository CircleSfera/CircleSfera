import { LEGAL_TEXTS_IN_FORCE_FROM } from '@circlesfera/shared';
import {
  AlertCircle,
  CloudUpload,
  Coins,
  CreditCard,
  Handshake,
  Landmark,
  ListChecks,
  Megaphone,
  RefreshCw,
  Scale,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  legalTextsDay,
  legalTextsInForce,
} from '../components/legal/legalTextsDate';
import { LegalDocumentLayout } from '../components/marketing';

const SECTIONS = [
  { id: 'acceptance', icon: Handshake },
  { id: 'eligibility', icon: UserCheck },
  { id: 'your-content', icon: CloudUpload },
  { id: 'rules', icon: ListChecks },
  { id: 'moderation', icon: Scale },
  { id: 'plans', icon: CreditCard },
  { id: 'creators', icon: Coins },
  { id: 'promotions', icon: Megaphone },
  { id: 'closing', icon: Trash2 },
  { id: 'liability', icon: AlertCircle },
  { id: 'changes', icon: RefreshCw },
  { id: 'law', icon: Landmark },
] as const;

/**
 * Teams on a Business profile, at the end of section 2 (owner decision of
 * 12 December 2026). Before the day it is in force, it is announced: marked
 * apart, under the day it applies from; from that day on, it is part of
 * section 2.
 */
function TeamsParagraph() {
  const { t, i18n } = useTranslation();
  const text = t('legal.terms.sections.s2_teams');

  if (legalTextsInForce()) {
    return (
      <p className="mt-4 max-w-prose text-base leading-relaxed text-white/70">
        {text}
      </p>
    );
  }

  return (
    <div className="mt-5 max-w-prose rounded-2xl border border-brand-primary/25 bg-brand-primary/8 p-4">
      <p className="text-sm font-semibold text-brand-primary-text">
        {t('legal.terms.announced_from', {
          date: legalTextsDay(LEGAL_TEXTS_IN_FORCE_FROM, i18n.language),
        })}
      </p>
      <p className="mt-2 text-base leading-relaxed text-white/70">{text}</p>
    </div>
  );
}

export default function TermsOfService() {
  const { t } = useTranslation();

  return (
    <LegalDocumentLayout
      seoTitle={t('legal.terms.title')}
      headerTitle={t('legal.terms.header_title')}
      badgeKey="legal.badges.terms_hub"
      quoteKey="legal.quotes.terms"
      sections={SECTIONS.map(({ id, icon }, index) => ({
        id,
        icon,
        title: t(`legal.terms.sections.s${index + 1}_title`),
        content: t(`legal.terms.sections.s${index + 1}_content`),
        extra: id === 'eligibility' ? <TeamsParagraph /> : undefined,
      }))}
    />
  );
}
