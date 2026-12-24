import { motion } from 'framer-motion';
import { ChevronRight } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useDwellTime } from '../hooks/useDwellTime';
import { usePostInteractions } from '../hooks/usePostInteractions';
import type { Post } from '../types';
import { postAspectClass } from '../utils/postShape';
import { recommendationSignalTexts } from '../utils/recommendationSignals';
import { PollWidget } from './interactive/PollWidget';
import AdStrip from './post/AdStrip';
import PostActions from './post/PostActions';
import PostContent from './post/PostContent';
import PostHeader from './post/PostHeader';
import PostMedia from './post/PostMedia';
import PostOverlays from './post/PostOverlays';

interface PostCardProps {
  post: Post;
  priority?: boolean;
}

export default memo(function PostCard({ post, priority }: PostCardProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [showWhy, setShowWhy] = useState(false);
  const interactions = usePostInteractions(post);
  useDwellTime(post.id, interactions.postRef);

  if (interactions.isDeleted) return null;

  const {
    postRef,
    menuButtonRef,
    showMenu,
    setShowMenu,
    likesCount,
    isBookmarked,
    isBookmarkPending,
    handleToggleBookmark,
    handleLikeToggle,
    handleShare,
    recordOpened,
  } = interactions;

  const handleCardClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    // A press inside a dialog the card opened is not a press on the card.
    if (!e.currentTarget.contains(target)) return;
    if (
      target.closest('button') ||
      target.closest('a') ||
      target.closest('svg') ||
      target.closest('input')
    ) {
      return;
    }
    // Only navigate if text was not selected to allow copy/pasting
    if (window.getSelection()?.toString().length) {
      return;
    }
    recordOpened();
    navigate(`/p/${post.id}`);
  };

  // Before the link answers: its author, a mention, a hashtag.
  const handleLinkClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (e.currentTarget.contains(target) && target.closest('a[href]')) {
      recordOpened();
    }
  };

  return (
    <>
      <motion.div
        ref={postRef}
        onClick={handleCardClick}
        onClickCapture={handleLinkClick}
        className="glass-panel-post rounded-lg overflow-hidden content-visibility-auto cursor-pointer"
        data-post-card="true"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2, ease: 'easeOut' }}
      >
        {post.recommendationReason && (
          <div className="px-2.5 py-1 text-xs border-b border-white/5 bg-white/2">
            <div className="flex items-center gap-1.5 text-white/60">
              {post.recommendationReason === 'close_friend' && (
                <>
                  <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
                  <span className="font-semibold text-green-400">
                    {t('post.recommendation.close_friends')}
                  </span>
                </>
              )}
              {post.recommendationReason === 'following' && (
                <>
                  <span className="w-1.5 h-1.5 rounded-full bg-blue-500" />
                  <span>{t('post.recommendation.following')}</span>
                </>
              )}
              {post.recommendationReason === 'favorite' && (
                <>
                  <span className="w-1.5 h-1.5 rounded-full bg-brand-secondary" />
                  <span>{t('post.recommendation.favorite')}</span>
                </>
              )}
              {post.recommendationReason === 'interest' && (
                <>
                  <span className="w-1.5 h-1.5 rounded-full bg-purple-500 animate-pulse" />
                  <span className="text-purple-300 font-medium">
                    {t('post.recommendation.interest')}
                  </span>
                </>
              )}
              {post.recommendationReason === 'popular' && (
                <>
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                  <span className="text-amber-300 font-medium">
                    {t('post.recommendation.popular')}
                  </span>
                </>
              )}
              {post.recommendationReason === 'new' && (
                <>
                  <span className="w-1.5 h-1.5 rounded-full bg-white/50" />
                  <span>{t('post.recommendation.new')}</span>
                </>
              )}
            </div>
            {post.recommendationSignals &&
              post.recommendationSignals.length > 0 && (
                <div className="mt-1 text-xs text-white/60">
                  {/* A control like any other: 44 px tall, as wide as its
                      words, and it says whether the reasons are open. */}
                  <button
                    type="button"
                    onClick={() => setShowWhy(!showWhy)}
                    aria-expanded={showWhy}
                    className="cursor-pointer hover:text-white font-medium inline-flex items-center gap-1 min-h-11 -ml-1 px-1 rounded-lg focus-visible:outline-2 focus-visible:outline-white/60"
                  >
                    <ChevronRight
                      aria-hidden="true"
                      className={`w-3.5 h-3.5 opacity-70 transition-transform ${showWhy ? 'rotate-90' : ''}`}
                    />
                    {t('post.recommendation.why')}
                  </button>
                  {showWhy && (
                    <div className="mt-1.5 pl-2 space-y-1.5 border-l-2 border-white/10 ml-1">
                      {recommendationSignalTexts(
                        post.recommendationSignals,
                        t,
                      ).map((explanation) => (
                        <p
                          key={explanation}
                          className="text-xs text-white/60 leading-relaxed"
                        >
                          {explanation}
                        </p>
                      ))}
                    </div>
                  )}
                </div>
              )}
          </div>
        )}

        <PostHeader
          post={post}
          menuButtonRef={menuButtonRef}
          onMenuToggle={() => setShowMenu(!showMenu)}
        />

        <PostMedia
          post={post}
          aspectRatio={postAspectClass(post)}
          objectFit="cover"
          priority={priority}
        />

        {post.ad && <AdStrip post={post} ad={post.ad} onOpen={recordOpened} />}

        {post.poll?.id && (
          <div className="px-3 pb-2 md:px-4 md:pb-3">
            <PollWidget pollId={post.poll.id} />
          </div>
        )}

        <div className="p-3 md:p-4 pb-2 md:pb-3">
          <PostActions
            post={post}
            isBookmarked={isBookmarked}
            onToggleBookmark={handleToggleBookmark}
            isBookmarkPending={isBookmarkPending}
            onLikeToggle={handleLikeToggle}
            onShare={handleShare}
            onOpen={recordOpened}
          />
          <PostContent post={post} likesCount={likesCount} />
        </div>
      </motion.div>

      <PostOverlays post={post} interactions={interactions} />
    </>
  );
});
