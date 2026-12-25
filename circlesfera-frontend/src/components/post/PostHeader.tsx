import { ArrowLeft, Globe, Lock, MoreHorizontal, Users } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import type { Post } from '../../types';
import { telemetry } from '../../utils/telemetry.js';
import UserAvatar from '../UserAvatar';
import { Button } from '../ui';
import type { VerificationLevel } from '../VerificationBadge';
import VerificationBadge from '../VerificationBadge';
import CollaboratorName from './CollaboratorName';
import WhyAdDialog from './WhyAdDialog';
import WhyPromotedDialog from './WhyPromotedDialog';

interface PostHeaderProps {
  post: Post;
  menuButtonRef: React.RefObject<HTMLButtonElement | null>;
  onMenuToggle: () => void;
  // Slightly larger avatar and padding for detail view
  size?: 'default' | 'lg';
  // Show back arrow button directly in header
  showBack?: boolean;
}

// Avatar, display name, username, verification, timestamp, and more menu
// Compact height — never dominates the post
// Avatar: 40px (md) standard, 44px detail

// Lightweight relative time — no date-fns dependency required
function relativeTime(dateStr: string): string {
  try {
    const diff = Date.now() - new Date(dateStr).getTime();
    const secs = Math.floor(diff / 1000);
    if (secs < 60) return `${secs}s`;
    const mins = Math.floor(secs / 60);
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h`;
    const days = Math.floor(hrs / 24);
    if (days < 7) return `${days}d`;
    const weeks = Math.floor(days / 7);
    if (weeks < 4) return `${weeks}sem`;
    const months = Math.floor(days / 30);
    if (months < 12) return `${months}mes`;
    return `${Math.floor(months / 12)}a`;
  } catch {
    return '';
  }
}

// Visibility indicator — uses Post['visibility'] if defined in shared types
const VisibilityIcon = ({ post }: { post: Post }) => {
  // Visibility may be on the base Post from shared; access safely
  const v = (post as any).visibility as string | undefined;
  if (!v || v === 'PUBLIC')
    return <Globe size={12} className="text-white/60" aria-hidden="true" />;
  if (v === 'FOLLOWERS')
    return <Users size={12} className="text-white/60" aria-hidden="true" />;
  if (v === 'PRIVATE')
    return <Lock size={12} className="text-white/60" aria-hidden="true" />;
  return null;
};

export default function PostHeader({
  post,
  menuButtonRef,
  onMenuToggle,
  size = 'default',
  showBack = false,
}: PostHeaderProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [whyOpen, setWhyOpen] = useState(false);
  const isLg = size === 'lg';

  const handleProfileClick = () => {
    telemetry.track({
      eventType: 'PROFILE_CLICK',
      targetId: post.profileId,
      targetType: 'USER',
    });
  };

  const timeAgo = relativeTime(post.createdAt as string);

  return (
    <div
      className={`${isLg ? 'px-3 py-2 md:py-2.5' : 'px-2.5 py-1.5 md:px-3 md:py-2'} flex items-center gap-2 md:gap-2.5`}
      style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}
    >
      {showBack && (
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="w-11 h-11 -ml-2 flex items-center justify-center text-white/80 hover:text-white hover:bg-white/10 rounded-full transition-all shrink-0 active:scale-95 cursor-pointer"
          aria-label={t('common.back')}
        >
          <ArrowLeft size={20} />
        </button>
      )}
      {/* Avatar with story ring glow */}
      <Link
        to={`/${post.profile.username}`}
        className="relative shrink-0"
        onClick={handleProfileClick}
        aria-label={t('common.view_profile', {
          username: post.profile.username,
        })}
      >
        <div
          className="absolute -inset-0.5 rounded-full opacity-55"
          style={{
            background: 'linear-gradient(135deg, #ff5757, #884cff)',
            filter: 'blur(1.5px)',
          }}
        />
        <UserAvatar
          src={post.profile.avatar || undefined}
          thumbnailUrl={post.profile.thumbnailUrl}
          standardUrl={post.profile.standardUrl}
          alt={post.profile.username || ''}
          className={`relative ${isLg ? 'w-10 h-10 md:w-11 md:h-11' : 'w-9 h-9 md:w-10 md:h-10'} rounded-full object-cover`}
        />
      </Link>

      {/* Author info */}
      <div className="flex-1 min-w-0 min-h-11 flex flex-col justify-center">
        <div className="flex items-center gap-1 min-w-0">
          <Link
            to={`/${post.profile.username}`}
            className="flex items-center gap-1 truncate hover:opacity-80 transition-opacity"
            onClick={handleProfileClick}
          >
            {/* Display name + verification */}
            <span className="text-sm font-bold text-white truncate leading-tight">
              {post.profile.fullName || post.profile.username}
            </span>
            <VerificationBadge
              level={post.profile.verificationLevel as VerificationLevel}
            />
          </Link>
          {/* The co-author, on a post made together */}
          <CollaboratorName
            post={post}
            className="text-sm font-bold text-white leading-tight"
          />
        </div>

        {/* Username + timestamp + visibility, and "Ad" or "Promoted", which
            opens why the post is shown */}
        <div className="flex items-center gap-1 mt-0.5 min-w-0">
          <Link
            to={`/${post.profile.username}`}
            className="flex items-center gap-1 min-w-0 hover:opacity-80 transition-opacity"
            onClick={handleProfileClick}
            tabIndex={-1}
          >
            <span className="text-xs font-medium text-white/60 truncate leading-tight">
              @{post.profile.username}
            </span>
            {timeAgo && (
              <>
                <span className="text-xs text-white/60" aria-hidden>
                  ·
                </span>
                <span className="text-xs text-white/60 shrink-0">
                  {timeAgo}
                </span>
              </>
            )}
            <VisibilityIcon post={post} />
          </Link>
          {post.isPromoted && (
            <>
              <span className="text-xs text-white/60" aria-hidden>
                ·
              </span>
              <button
                type="button"
                onClick={() => setWhyOpen(true)}
                aria-label={t(post.ad ? 'post.ad.why_open' : 'post.why.open')}
                className="inline-flex items-center min-h-11 -my-3.5 px-1 -mx-1 text-brand-primary-text font-semibold shrink-0 rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/50"
                style={{
                  fontSize: 'var(--text-badge, 11px)',
                  letterSpacing: '0.06em',
                }}
              >
                {t(post.ad ? 'post.ad.label' : 'post.header.promoted')}
              </button>
            </>
          )}
        </div>
      </div>

      {/* More menu — 44x44 for mobile density accessibility */}
      <Button
        ref={menuButtonRef}
        onClick={onMenuToggle}
        variant="ghost"
        size="icon"
        className="text-white/60 hover:text-white hover:bg-white/8 rounded-full shrink-0 w-11 h-11"
        aria-label={t('post.header.more_options')}
      >
        <MoreHorizontal size={18} />
      </Button>
      {post.ad && (
        <WhyAdDialog
          ad={post.ad}
          isOpen={whyOpen}
          onClose={() => setWhyOpen(false)}
        />
      )}
      {post.isPromoted && !post.ad && (
        <WhyPromotedDialog
          isOpen={whyOpen}
          onClose={() => setWhyOpen(false)}
          username={post.profile.username}
          countries={post.promotionCountries ?? []}
          languages={post.promotionLanguages}
        />
      )}
    </div>
  );
}
