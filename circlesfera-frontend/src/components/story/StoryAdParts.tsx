import type { ShownAd } from '@circlesfera/shared';
import { Flag, Info, MoreHorizontal, UserX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useHideAdvertiser } from '../../hooks/useHideAdvertiser';
import type { Post } from '../../types';
import ReportModal from '../modals/ReportModal';
import AdStrip from '../post/AdStrip';
import WhyAdDialog from '../post/WhyAdDialog';
import { OptionRow, OptionsSheet } from '../sheets/OptionsSheet';
import UserAvatar from '../UserAvatar';

/** What is open over an ad between stories, which waits meanwhile. */
export type StoryAdPanel = 'menu' | 'why' | 'report';

interface HeaderProps {
  post: Post;
  onOpenPanel: (panel: StoryAdPanel) => void;
}

/** Whose ad it is, and that it is one, which opens why it is shown. */
export function StoryAdHeader({ post, onOpenPanel }: HeaderProps) {
  const { t } = useTranslation();
  const { profile } = post;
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
          className="inline-flex min-h-11 -my-3 items-center text-white font-semibold text-[15px] leading-tight drop-shadow-lg"
        >
          <span className="truncate">{profile.username}</span>
        </Link>
        <button
          type="button"
          onClick={() => onOpenPanel('why')}
          aria-label={t('post.ad.why_open')}
          className="min-h-11 -my-3 self-start text-white/80 text-[13px] font-medium leading-tight drop-shadow-lg hover:text-white"
        >
          {t('post.ad.label')}
        </button>
      </div>
    </div>
  );
}

export function StoryAdMenuButton({ onOpen }: { onOpen: () => void }) {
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
export function StoryAdPanels({
  post,
  ad,
  panel,
  onChange,
  onHidden,
}: {
  post: Post;
  ad: ShownAd;
  panel: StoryAdPanel | null;
  onChange: (panel: StoryAdPanel | null) => void;
  // Its advertiser was hidden: it is not to be watched any longer.
  onHidden: () => void;
}) {
  const { t } = useTranslation();
  const { hideAdvertiser } = useHideAdvertiser();
  const close = () => onChange(null);
  const username = post.profile.username ?? '';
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
              hideAdvertiser({ profileId: post.profileId, username });
              onHidden();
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
      <WhyAdDialog ad={ad} isOpen={panel === 'why'} onClose={close} />
      <ReportModal
        isOpen={panel === 'report'}
        onClose={close}
        targetType="POST"
        targetId={post.id}
      />
    </>
  );
}
