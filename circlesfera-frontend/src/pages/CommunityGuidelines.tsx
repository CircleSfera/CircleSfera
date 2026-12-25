import {
  BadgeCheck,
  Ban,
  BookOpen,
  Coins,
  Copyright,
  Flag,
  Gavel,
  Heart,
  Undo2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLegalSections } from '../components/legal/useLegalSections';
import { LegalDocumentLayout } from '../components/marketing';

const SECTIONS = [
  { id: 'purpose', icon: BookOpen },
  { id: 'respect', icon: Heart },
  { id: 'not-allowed', icon: Ban },
  { id: 'authenticity', icon: BadgeCheck },
  { id: 'copyright', icon: Copyright },
  { id: 'creators', icon: Coins },
  { id: 'reporting', icon: Flag },
  { id: 'sanctions', icon: Gavel },
  { id: 'appeals', icon: Undo2 },
] as const;

export default function CommunityGuidelines() {
  const { t } = useTranslation();
  const sections = useLegalSections('community', SECTIONS);

  return (
    <LegalDocumentLayout
      seoTitle={t('legal.community.title')}
      headerTitle={t('legal.community.header_title')}
      quoteKey="legal.quotes.community"
      sections={sections}
    />
  );
}
