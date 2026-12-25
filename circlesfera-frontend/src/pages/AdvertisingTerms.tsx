import {
  Ban,
  Building2,
  CreditCard,
  Eye,
  FileText,
  Gavel,
  Landmark,
  LineChart,
  Megaphone,
  OctagonX,
  RefreshCw,
  Scale,
  Tag,
  Undo2,
  UserCheck,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { LegalDocumentLayout } from '../components/marketing';

const SECTIONS = [
  { id: 'scope', icon: FileText },
  { id: 'who', icon: Building2 },
  { id: 'campaigns', icon: Megaphone },
  { id: 'review', icon: UserCheck },
  { id: 'not-allowed', icon: Ban },
  { id: 'label', icon: Eye },
  { id: 'price', icon: Tag },
  { id: 'payment', icon: CreditCard },
  { id: 'refunds', icon: Undo2 },
  { id: 'disputes', icon: Landmark },
  { id: 'reports', icon: LineChart },
  { id: 'suspension', icon: OctagonX },
  { id: 'liability', icon: Scale },
  { id: 'changes', icon: RefreshCw },
  { id: 'law', icon: Gavel },
] as const;

/**
 * What a company accepts with each payment of a campaign (AD_TERMS_VERSION).
 * Reached from that payment, and not listed by the search engines.
 */
export default function AdvertisingTerms() {
  const { t } = useTranslation();

  return (
    <LegalDocumentLayout
      seoTitle={t('legal.ad_terms.title')}
      headerTitle={t('legal.ad_terms.header_title')}
      quoteKey="legal.quotes.ad_terms"
      noIndex
      sections={SECTIONS.map(({ id, icon }, index) => ({
        id,
        icon,
        title: t(`legal.ad_terms.sections.s${index + 1}_title`),
        content: t(`legal.ad_terms.sections.s${index + 1}_content`),
      }))}
    />
  );
}
