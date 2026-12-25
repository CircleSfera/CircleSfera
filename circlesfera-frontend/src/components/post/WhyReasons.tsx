import {
  Clock,
  Hash,
  Heart,
  type LucideIcon,
  Megaphone,
  MessageCircle,
  Sparkles,
  TrendingUp,
  User,
  UserCheck,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PostWhyReason } from '../../services/posts.service';
import { countryName } from '../../utils/countries';
import { aimedLanguages, languageName } from '../../utils/languages';

const ICONS: Record<PostWhyReason['code'], LucideIcon> = {
  own: User,
  following: UserCheck,
  engaged_with_author: MessageCircle,
  liked_similar_tags: Hash,
  similar_content: Heart,
  popular: TrendingUp,
  new: Clock,
  promoted: Megaphone,
};

/** The reasons a post is shown to someone, in words, one per row. */
export function WhyReasons({ reasons }: { reasons: PostWhyReason[] }) {
  const { t, i18n } = useTranslation();
  const list = (items: string[]) =>
    new Intl.ListFormat(i18n.language, {
      style: 'long',
      type: 'conjunction',
    }).format(items);

  const sentence = (reason: PostWhyReason): string => {
    switch (reason.code) {
      case 'following':
      case 'engaged_with_author':
        return t(`post.why_seeing.${reason.code}`, {
          username: reason.username,
        });
      case 'liked_similar_tags':
        return t('post.why_seeing.liked_similar_tags', {
          tags: list(reason.tags.map((tag) => `#${tag}`)),
        });
      case 'promoted': {
        const paid = t('post.why.paid_by', { username: reason.username });
        const where = reason.countries.length
          ? t('post.why.countries', {
              list: list(
                reason.countries.map((c) => countryName(c, i18n.language)),
              ),
            })
          : t('post.why.everywhere');
        const inTheirs = aimedLanguages(reason.languages).map((code) =>
          t('post.why.language', {
            language: languageName(code, i18n.language),
          }),
        );
        return [paid, where, ...inTheirs].join(' ');
      }
      default:
        return t(`post.why_seeing.${reason.code}`);
    }
  };

  return (
    <ul className="space-y-2">
      {reasons.map((reason) => {
        const Icon = ICONS[reason.code] ?? Sparkles;
        return (
          <li
            key={reason.code}
            className="flex items-start gap-3 rounded-xl bg-white/5 border border-white/5 px-3 py-2.5 min-h-11"
          >
            <Icon
              size={18}
              className="shrink-0 mt-0.5 text-brand-primary-text"
              aria-hidden="true"
            />
            <span>{sentence(reason)}</span>
          </li>
        );
      })}
    </ul>
  );
}
