import type { ShownAd } from '@circlesfera/shared';
import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useStartChat } from '../../hooks/useStartChat';
import type { Post } from '../../types';
import { Button } from '../ui';
import { type ButtonVariant, buttonLook } from '../ui/buttonLook';

interface Props {
  post: Post;
  ad: ShownAd;
  // Told when its button is pressed and it is no link of the card.
  onOpen: () => void;
  // Over the video of a Frame, instead of under the picture of a post.
  overVideo?: boolean;
}

// With the picture of an ad: who it is for, who pays for it when it is
// somebody else, the page it leads to, and the button that does what the campaign is for.
export default function AdStrip({ post, ad, onOpen, overVideo }: Props) {
  const { t } = useTranslation();
  return (
    <div
      className={`flex flex-wrap items-center gap-3 ${
        overVideo
          ? 'pointer-events-auto mb-2 text-white/80 drop-shadow-lg'
          : 'justify-between px-3 py-3 md:px-4 border-b border-white/5 text-white/60'
      }`}
    >
      <div className="min-w-0 text-xs leading-relaxed wrap-break-word">
        <p>{t('post.ad.advertiser', { name: ad.advertiser })}</p>
        {ad.payer && <p>{t('post.ad.payer', { name: ad.payer })}</p>}
        {/* Whole, never cut: its end is what says whose page it is. */}
        {ad.destinationUrl && <p>{siteOf(ad.destinationUrl)}</p>}
      </div>
      <AdButton
        post={post}
        ad={ad}
        onOpen={onOpen}
        look={overVideo ? 'glass' : 'secondary'}
      />
    </div>
  );
}

function AdButton({
  post,
  ad,
  onOpen,
  look,
}: Omit<Props, 'overVideo'> & { look: ButtonVariant }) {
  const { t } = useTranslation();
  const { startChat, isStarting } = useStartChat();
  switch (ad.objective) {
    case 'LINK_CLICKS':
      return ad.destinationUrl ? (
        <a
          href={ad.destinationUrl}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className={buttonLook(look)}
        >
          {t('post.ad.visit')}
          <ExternalLink size={16} aria-hidden="true" />
        </a>
      ) : null;
    case 'PROFILE_VISITS':
      return (
        <Link to={`/${post.profile.username}`} className={buttonLook(look)}>
          {t('post.ad.profile')}
        </Link>
      );
    case 'MESSAGES':
      return (
        <Button
          variant={look}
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
