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
import { useLegalSections } from '../components/legal/useLegalSections';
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

export default function PrivacyPolicy() {
  const { t } = useTranslation();

  const sections = useLegalSections('privacy', SECTIONS);

  return (
    <LegalDocumentLayout
      seoTitle={t('legal.privacy.title')}
      headerTitle={t('legal.privacy.header_title')}
      quoteKey="legal.quotes.privacy"
      sections={sections}
    />
  );
}
