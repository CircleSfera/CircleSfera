import type { ShownAd } from '@circlesfera/shared';
import { Flag, Info, MoreHorizontal, UserX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useHideAdvertiser } from '../../hooks/useHideAdvertiser';
import type { Post, Story } from '../../types';
import { payerOf } from '../../utils/storyAds';
import ReportModal from '../modals/ReportModal';
import AdStrip from '../post/AdStrip';
import WhyAdDialog from '../post/WhyAdDialog';
import WhyPromotedDialog from '../post/WhyPromotedDialog';
import { OptionRow, OptionsSheet } from '../sheets/OptionsSheet';
import UserAvatar from '../UserAvatar';
import VerificationBadge, {
  type VerificationLevel,
} from '../VerificationBadge';

/**
 * What is open over an ad, or a promoted story, between stories, which waits
 * meanwhile.
 */
export type StoryPaidPanel = 'menu' | 'why' | 'report';

interface HeaderProps {
  story: Story;
  onOpenPanel: (panel: StoryPaidPanel) => void;
}

/**
 * Whose ad or promoted story it is, and that it is one, which opens why it is
 * shown.
 */
export function StoryPaidHeader({ story, onOpenPanel }: HeaderProps) {
  const { t } = useTranslation();
  const { profile, adPost } = story;
  return (
    <div className="flex min-w-0 items-center gap-3 pointer-events-auto">
      <Link
        to={`/${profile.username}`}
        tabIndex={-1}
        aria-hidden="true"
        className="shrink-0 ring-1 ring-white/20 rounded-full shadow-lg"
      >
        <UserAvatar
          src={profile.avatar}
          thumbnailUrl={profile.thumbnailUrl}
          standardUrl={profile.standardUrl}
          alt={profile.username || ''}
          size="compact"
        />
      </Link>
      <div className="flex min-w-0 flex-col">
        <Link
          to={`/${profile.username}`}
          className="inline-flex min-h-11 -my-3 items-center gap-1 text-white font-semibold text-[15px] leading-tight drop-shadow-lg"
        >
          <span className="truncate">{profile.username}</span>
          {!adPost && (
            <VerificationBadge
              level={profile.verificationLevel as VerificationLevel}
              size={14}
            />
          )}
        </Link>
        <button
          type="button"
          onClick={() => onOpenPanel('why')}
          aria-label={t(adPost ? 'post.ad.why_open' : 'post.why.open')}
          className="min-h-11 -my-3 self-start text-white text-[13px] font-medium leading-tight drop-shadow-lg"
        >
          {t(adPost ? 'post.ad.label' : 'post.header.promoted')}
        </button>
      </div>
    </div>
  );
}

export function StoryPaidMenuButton({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={t('post.header.more_options')}
      className="text-white/80 bg-black/30 hover:bg-black/50 w-11 h-11 flex items-center justify-center rounded-full backdrop-blur-md transition-colors shadow-lg"
    >
      <MoreHorizontal size={20} />
    </button>
  );
}

/** What the ad says, who it is for and who pays, and its button. */
export function StoryAdFooter({
  post,
  ad,
  onOpen,
}: {
  post: Post;
  ad: ShownAd;
  onOpen: () => void;
}) {
  return (
    <div>
      {post.caption && (
        <p className="mb-2 line-clamp-2 text-sm text-white drop-shadow-lg wrap-break-word">
          {post.caption}
        </p>
      )}
      <AdStrip post={post} ad={ad} onOpen={onOpen} overVideo />
    </div>
  );
}

/** Its options, why it is shown, and a report of it. */
export function StoryPaidPanels({
  story,
  panel,
  onChange,
  onHidden,
}: {
  story: Story;
  panel: StoryPaidPanel | null;
  onChange: (panel: StoryPaidPanel | null) => void;
  // Whoever pays for it was hidden: it is not to be watched any longer.
  onHidden: (payer: string) => void;
}) {
  const { t } = useTranslation();
  const { hideAdvertiser } = useHideAdvertiser();
  const close = () => onChange(null);
  const { adPost } = story;
  const username = story.profile.username ?? '';
  const payer = payerOf(story);
  if (!payer) return null;
  return (
    <>
      <OptionsSheet
        isOpen={panel === 'menu'}
        onClose={close}
        title={t('frames.options')}
      >
        <div className="px-2 pb-2 space-y-0.5">
          <OptionRow
            icon={Info}
            label={t('post.why_seeing.open')}
            onClick={() => onChange('why')}
          />
          <OptionRow
            icon={UserX}
            label={t('post.menu.hide_advertiser', { username })}
            onClick={() => {
              close();
              hideAdvertiser({ profileId: payer, username, isStory: !adPost });
              onHidden(payer);
            }}
          />
          <OptionRow
            icon={Flag}
            label={t('post.menu.report')}
            onClick={() => onChange('report')}
            variant="danger"
          />
        </div>
      </OptionsSheet>
      {adPost?.ad ? (
        <WhyAdDialog ad={adPost.ad} isOpen={panel === 'why'} onClose={close} />
      ) : (
        <WhyPromotedDialog
          isStory
          isOpen={panel === 'why'}
          onClose={close}
          username={username}
          countries={story.promotionCountries ?? []}
          languages={story.promotionLanguages}
        />
      )}
      <ReportModal
        isOpen={panel === 'report'}
        onClose={close}
        targetType={adPost ? 'POST' : 'STORY'}
        targetId={adPost?.id ?? story.id}
      />
    </>
  );
}
