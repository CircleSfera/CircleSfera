import { useQuery } from '@tanstack/react-query';
import {
  CircleHelp,
  CreditCard,
  Flag,
  type LucideIcon,
  Search,
  User,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import SEO from '../components/common/SEO';
import { MarketingPage, MarketingPageHeader } from '../components/marketing';
import { ITEM_TITLE } from '../components/marketing/titles';
import { ArticleLinks } from '../components/support/ArticleLinks';
import { HelpContact } from '../components/support/HelpContact';
import { IconTile } from '../components/ui/IconTile';
import { Input } from '../components/ui/Input';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { type HelpTopic, helpCentreApi } from '../services/helpCentre.service';
import { helpTopicLabel } from '../utils/helpTopic';

const TOPICS: HelpTopic[] = ['ACCOUNT', 'PAYMENTS', 'CONTENT', 'OTHER'];
const TOPIC_ICONS: Record<HelpTopic, LucideIcon> = {
  ACCOUNT: User,
  PAYMENTS: CreditCard,
  CONTENT: Flag,
  OTHER: CircleHelp,
};
// A search of fewer characters finds nothing.
const MIN_SEARCH = 2;

// Guest /help — the help centre: the published articles by topic, and a
// search over them.
export default function HelpCentre() {
  const { t, i18n } = useTranslation();
  const [typed, setTyped] = useState('');
  const words = useDebouncedValue(typed.trim());
  const searching = words.length >= MIN_SEARCH;

  const { data, isError, isPending } = useQuery({
    queryKey: ['help', 'articles', i18n.language, searching ? words : ''],
    queryFn: () =>
      helpCentreApi
        .list(i18n.language, searching ? words : undefined)
        .then((res) => res.data),
  });
  const articles = data?.articles ?? [];

  return (
    <MarketingPage>
      <SEO
        title={t('helpCentre.seo_title')}
        description={t('helpCentre.seo_desc')}
      />

      <div className="mx-auto w-full max-w-4xl px-6 pb-16 sm:pb-24">
        <MarketingPageHeader
          className="pt-12 pb-8 sm:pt-20 sm:pb-10"
          title={t('helpCentre.title')}
          description={t('helpCentre.subtitle')}
        />

        <search className="mx-auto block w-76 max-w-full sm:w-96">
          <Input
            id="help-search"
            type="search"
            aria-label={t('helpCentre.search_label')}
            placeholder={t('helpCentre.search_placeholder')}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            icon={<Search size={18} aria-hidden />}
            maxLength={100}
          />
        </search>

        <div
          className={
            searching || isError || isPending || articles.length === 0
              ? 'mx-auto mt-10 max-w-md text-center'
              : 'mt-14'
          }
          aria-live="polite"
        >
          {isError ? (
            <p className="text-base text-white/60" role="alert">
              {t('helpCentre.load_error')}
            </p>
          ) : isPending ? (
            <p className="text-base text-white/60">{t('common.loading')}</p>
          ) : searching ? (
            articles.length > 0 ? (
              <section aria-labelledby="help-results">
                <h2
                  id="help-results"
                  className="mb-3 text-sm font-semibold text-white/60"
                >
                  {t('helpCentre.results', { count: articles.length })}
                </h2>
                <ArticleLinks articles={articles} />
              </section>
            ) : (
              <p className="text-base text-white/60">
                {t('helpCentre.no_results', { words })}
              </p>
            )
          ) : articles.length === 0 ? (
            <p className="text-base text-white/60">{t('helpCentre.empty')}</p>
          ) : (
            <div className="mx-auto grid max-w-md gap-x-16 gap-y-12 lg:max-w-none lg:grid-cols-2">
              {TOPICS.map((topic) => {
                const ofTopic = articles.filter((one) => one.topic === topic);
                if (ofTopic.length === 0) return null;
                return (
                  <section key={topic} aria-labelledby={`help-${topic}`}>
                    <h2
                      id={`help-${topic}`}
                      className={`mb-3 flex items-center gap-3 ${ITEM_TITLE}`}
                    >
                      <IconTile icon={TOPIC_ICONS[topic]} size="sm" />
                      {helpTopicLabel(t, topic)}
                    </h2>
                    <ArticleLinks articles={ofTopic} />
                  </section>
                );
              })}
            </div>
          )}
        </div>

        <HelpContact />
      </div>
    </MarketingPage>
  );
}
