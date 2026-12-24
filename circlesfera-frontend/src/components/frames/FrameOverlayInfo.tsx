import { LayoutTemplate, MapPin, Music } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { FrameFollow } from '../../hooks/useFrameFollow';
import type { Post } from '../../types';
import AdStrip from '../post/AdStrip';
import CollaboratorName from '../post/CollaboratorName';
import RichText from '../RichText';
import UserAvatar from '../UserAvatar';

interface FrameOverlayInfoProps {
  post: Post;
  follow: FrameFollow;
  isCaptionExpanded: boolean;
  onCaptionExpandedChange: (expanded: boolean) => void;
  // Of an ad: why it is shown, and that its button was pressed.
  onWhy: () => void;
  onAdOpen: () => void;
}

export default function FrameOverlayInfo({
  post,
  follow,
  isCaptionExpanded,
  onCaptionExpandedChange,
  onWhy,
  onAdOpen,
}: FrameOverlayInfoProps) {
  const { t } = useTranslation();

  return (
    <div className="absolute bottom-4 md:bottom-3 left-0 right-12 px-4 pb-1.5 flex flex-col justify-end z-20 pointer-events-none">
      <div className="flex items-center gap-2 pointer-events-auto">
        <Link
          to={`/${post.profile.username}`}
          className="relative shrink-0 p-1.5 -m-1.5"
          aria-label={t('common.view_profile', {
            username: post.profile.username,
          })}
        >
          <UserAvatar
            src={post.profile.avatar}
            alt={post.profile.username || ''}
            size="sm"
            className="border border-white/20 shadow-lg"
          />
        </Link>
        <div className="flex flex-col min-w-0">
          <div className="flex items-center gap-2">
            <Link
              to={`/${post.profile.username}`}
              className="min-h-11 min-w-11 flex items-center font-bold text-sm text-white drop-shadow-lg hover:underline transition-all truncate"
            >
              {post.profile.username}
            </Link>
            <CollaboratorName
              post={post}
              className="font-bold text-sm text-white drop-shadow-lg min-h-11"
            />
            {follow.button && (
              <button
                type="button"
                onClick={follow.follow}
                // A request sent is told, not taken back from here.
                disabled={follow.button === 'requested' || follow.isFollowing}
                className="group/follow min-h-11 flex items-center shrink-0 transition-transform enabled:active:scale-95"
              >
                {/* A small pill to look at, 44 px to touch. */}
                <span
                  className={`px-3 py-1 border rounded-full text-xs font-semibold text-white transition-colors ${
                    follow.button === 'requested'
                      ? 'border-transparent bg-white/20'
                      : 'border-white/80 group-enabled/follow:group-hover/follow:bg-white/10'
                  }`}
                >
                  {follow.button === 'requested'
                    ? t('profile.actions.requested')
                    : t('suggestions.follow')}
                </span>
              </button>
            )}
          </div>

          {post.ad && (
            <button
              type="button"
              onClick={onWhy}
              aria-label={t('post.ad.why_open')}
              className="min-h-11 -my-3.5 self-start text-xs font-semibold text-white drop-shadow-lg hover:underline"
            >
              {t('post.ad.label')}
            </button>
          )}
        </div>
      </div>

      {post.ad && (
        <div className="mt-2">
          <AdStrip post={post} ad={post.ad} onOpen={onAdOpen} overVideo />
        </div>
      )}

      {post.caption && (
        <div className="pointer-events-auto mb-1.5 pr-1">
          <div
            data-frame-caption
            className={`text-xs md:text-sm text-white drop-shadow-lg transition-all ${
              isCaptionExpanded ? '' : 'line-clamp-2'
            }`}
          >
            <RichText text={post.caption} />
          </div>
          {post.caption.length > 80 && (
            <button
              type="button"
              onClick={() => onCaptionExpandedChange(!isCaptionExpanded)}
              className="min-h-11 min-w-11 -mt-3 text-left text-white/80 font-bold text-xs drop-shadow-lg hover:text-white"
            >
              {isCaptionExpanded
                ? t('frames.caption_less')
                : t('frames.caption_more')}
            </button>
          )}
        </div>
      )}

      {(post.place?.name || post.location) &&
        (post.place?.id ? (
          <Link
            to={`/explore/places/${post.place.id}`}
            className="pointer-events-auto mb-1.5 min-h-11 -my-2 text-xs text-white/80 drop-shadow-lg flex items-center gap-1 min-w-0 hover:text-white"
          >
            <MapPin size={12} className="shrink-0" aria-hidden />
            <span className="truncate">
              {post.place.fullName || post.place.name}
            </span>
          </Link>
        ) : (
          <p className="pointer-events-auto mb-1.5 text-xs text-white/80 drop-shadow-lg flex items-center gap-1 min-w-0">
            <MapPin size={12} className="shrink-0" aria-hidden />
            <span className="truncate">{post.location}</span>
          </p>
        ))}

      <Link
        to={post.audioId ? `/audio/${post.audioId}` : `/p/${post.id}`}
        className="min-h-11 -mb-3.5 flex items-center gap-1.5 pointer-events-auto text-white drop-shadow-lg hover:opacity-80 transition min-w-0"
      >
        <Music size={12} className="shrink-0" />
        <div className="overflow-hidden whitespace-nowrap max-w-44 relative mask-[linear-gradient(to_right,white_80%,transparent)]">
          <div className="animate-marquee inline-block text-xs font-medium">
            {post.audio
              ? `${post.audio.title} - ${post.audio.artist || t('frames.artist_fallback')}`
              : t('frames.original_audio', { username: post.profile.username })}
          </div>
        </div>
      </Link>

      {(post.studioTemplate || post.madeWithTemplate) && (
        <div className="mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          {post.studioTemplate && (
            <Link
              to={`/edits?template=${post.id}`}
              className="pointer-events-auto inline-flex min-h-11 items-center gap-1.5 rounded-full bg-white/15 px-3 text-xs font-semibold text-white backdrop-blur-md hover:bg-white/25"
            >
              <LayoutTemplate size={14} aria-hidden />
              {t('frames.template.use', { count: post.studioTemplate.uses })}
            </Link>
          )}
          {post.madeWithTemplate && (
            <Link
              to={`/p/${post.madeWithTemplate.postId}`}
              className="pointer-events-auto inline-flex min-h-11 items-center gap-1 text-xs text-white/80 drop-shadow-lg hover:text-white"
            >
              {t('frames.template.by', {
                username: post.madeWithTemplate.username,
              })}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
