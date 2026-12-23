import { Building2, Mail, ScrollText, Tag } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { seller } from '../components/legal/seller';
import { LegalDocumentLayout } from '../components/marketing';
import NotFound from './NotFound';

const SECTIONS = [
  { id: 'provider', icon: Building2 },
  { id: 'contact', icon: Mail },
  { id: 'prices', icon: Tag },
  { id: 'terms', icon: ScrollText },
] as const;

/** Who provides CircleSfera and how to reach them. */
export default function LegalNotice() {
  const { t } = useTranslation();
  const provider = seller();
  if (!provider) return <NotFound />;

  return (
    <LegalDocumentLayout
      seoTitle={t('legal.notice.title')}
      headerTitle={t('legal.notice.header_title')}
      badgeKey="legal.badges.notice_hub"
      quoteKey="legal.quotes.notice"
      // It names a person: open to whoever comes, not found by their name.
      noIndex
      sections={SECTIONS.map(({ id, icon }, index) => ({
        id,
        icon,
        title: t(`legal.notice.sections.s${index + 1}_title`),
        content: t(`legal.notice.sections.s${index + 1}_content`, {
          ...provider,
        }),
      }))}
    />
  );
}
