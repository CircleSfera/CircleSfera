import type { ShownAd } from '@circlesfera/shared';
import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useStartChat } from '../../hooks/useStartChat';
import type { Post } from '../../types';
import { Button } from '../ui';
import { buttonLook } from '../ui/buttonLook';

interface Props {
  post: Post;
  ad: ShownAd;
  // Told when its button is pressed and it is no link of the card.
  onOpen: () => void;
}

// Under the picture of an ad: who it is for, who pays for it when it is
// somebody else, the page it leads to, and the button that does what the campaign is for.
export default function AdStrip({ post, ad, onOpen }: Props) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-3 md:px-4 border-b border-white/5">
      <div className="min-w-0 text-xs text-white/60 leading-relaxed wrap-break-word">
        <p>{t('post.ad.advertiser', { name: ad.advertiser })}</p>
        {ad.payer && <p>{t('post.ad.payer', { name: ad.payer })}</p>}
        {/* Whole, never cut: its end is what says whose page it is. */}
        {ad.destinationUrl && <p>{siteOf(ad.destinationUrl)}</p>}
      </div>
      <AdButton post={post} ad={ad} onOpen={onOpen} />
    </div>
  );
}

function AdButton({ post, ad, onOpen }: Props) {
  const { t } = useTranslation();
  const { startChat, isStarting } = useStartChat();
  switch (ad.objective) {
    case 'LINK_CLICKS':
      return ad.destinationUrl ? (
        <a
          href={ad.destinationUrl}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className={buttonLook('secondary')}
        >
          {t('post.ad.visit')}
          <ExternalLink size={16} aria-hidden="true" />
        </a>
      ) : null;
    case 'PROFILE_VISITS':
      return (
        <Link
          to={`/${post.profile.username}`}
          className={buttonLook('secondary')}
        >
          {t('post.ad.profile')}
        </Link>
      );
    case 'MESSAGES':
      return (
        <Button
          variant="secondary"
          disabled={isStarting}
          onClick={() => {
            onOpen();
            void startChat(post.profileId);
          }}
        >
          {t('post.ad.message')}
        </Button>
      );
    default:
      return null;
  }
}

function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}
