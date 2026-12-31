import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Heart, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useAdEvents } from '../hooks/useAdEvents';
import { useFrameFollow } from '../hooks/useFrameFollow';
import { useHideAdvertiser } from '../hooks/useHideAdvertiser';
import { usePromotionsOnSale } from '../hooks/usePromotionsOnSale';
import { useSyncedLibraryAudio } from '../hooks/useSyncedLibraryAudio';
import { archiveApi, bookmarksApi, likesApi, postsApi } from '../services';
import { creatorApi } from '../services/creator.service';
import { studioTemplatesApi } from '../services/studioTemplates.service';
import { useAuthStore } from '../stores/authStore';
import { useFrameStore } from '../stores/frameStore';
import type { Post } from '../types';
import { libraryTrackUrl } from '../utils/libraryAudio';
import { logger } from '../utils/logger';
import { queryKeys, refreshPostLists } from '../utils/queryKeys';
import { canOfferStoryShare, postStoryCard } from '../utils/storyShare';
import HlsVideoPlayer from './common/HlsVideoPlayer';
import FrameActionRail from './frames/FrameActionRail';
import FrameCoverPicker from './frames/FrameCoverPicker';
import type { FrameMenuActions } from './frames/FrameOptionsSheet';
import FrameOverlayInfo from './frames/FrameOverlayInfo';
import ConfirmModal from './modals/ConfirmModal';
import ReportModal from './modals/ReportModal';
import EditCaptionDialog from './post/EditCaptionDialog';
import SensitiveCover, { SENSITIVE_BLUR } from './post/SensitiveCover';
import WhyAdDialog from './post/WhyAdDialog';
import WhySeeingDialog from './post/WhySeeingDialog';
import { buildPostElement } from './story/storyComposer.append';
import { storyStartRoute } from './story/storyStart';

const PromoteModal = lazy(() => import('./creator/PromoteModal'));

// Longer than this, a video shows how far it is without being pointed at.
const LONG_VIDEO_SECONDS = 180;

interface FrameItemProps {
  post: Post;
  isActive: boolean;
  isNext?: boolean;
  /** Opened by its own address, not placed there by the order of Frames. */
  isLinked?: boolean;
  onCommentsOpen?: () => void;
  onShareOpen?: () => void;
  onSaveOpen?: () => void;
  onMenuOpen?: () => void;
  onRegisterMenuActions?: (actions: FrameMenuActions | null) => void;
}

export default function FrameItem({
  post,
  isActive,
  isNext,
  isLinked,
  onCommentsOpen,
  onShareOpen,
  onSaveOpen,
  onMenuOpen,
  onRegisterMenuActions,
}: FrameItemProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const videoRef = useRef<HTMLVideoElement>(null);
  const watchTimeRef = useRef(0);
  const lastUpdateRef = useRef(Date.now());
  const lastTimeRef = useRef(0);
  const [showHeartAnim, setShowHeartAnim] = useState(false);
  const [likesCount, setLikesCount] = useState(post._count?.likes || 0);
  const profile = useAuthStore((state) => state.profile);
  // Promoting follows the kind of account, not a paid plan.
  // Promotions are bought on the web only: never offered in the apps.
  const canPromote = usePromotionsOnSale();
  const { isMuted, toggleMute, setMuted } = useFrameStore();
  const queryClient = useQueryClient();

  const [showPlayAnim, setShowPlayAnim] = useState<'play' | 'pause' | null>(
    null,
  );
  const [isCaptionExpanded, setIsCaptionExpanded] = useState(false);
  // Sensitive content stays covered, still and without sound, until the person
  // who asked for the blur presses on it.
  const [revealed, setRevealed] = useState(false);
  const isCovered = !!post.shouldBlurSensitive && !revealed;
  const isPlaying = isActive && !isCovered;
  const [showReportModal, setShowReportModal] = useState(false);
  const [showWhy, setShowWhy] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showPromoteModal, setShowPromoteModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editCaption, setEditCaption] = useState(post.caption || '');
  // The cover being chosen in the dialog; none while it is left as it is.
  const [editCover, setEditCover] = useState<number | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);

  const { data: bookmarkData } = useQuery({
    queryKey: queryKeys.bookmark(post.id),
    queryFn: () => bookmarksApi.check(post.id),
  });
  const isBookmarked = bookmarkData?.data?.bookmarked ?? false;

  const deleteMutation = useMutation({
    mutationFn: () => postsApi.delete(post.id),
    onSuccess: () => {
      refreshPostLists(queryClient);
    },
  });

  // Archiving takes the frame off the profile and every list, into its
  // author's archive, with its likes and comments.
  const archiveMutation = useMutation({
    mutationFn: () => archiveApi.archive(post.id),
    onSuccess: () => {
      toast.success(t('settings.archive.archived'));
      refreshPostLists(queryClient);
      queryClient.invalidateQueries({ queryKey: queryKeys.archive() });
    },
    onError: () => {
      toast.error(t('settings.archive.archive_error'));
    },
  });
  // The same function on every render: handing it to the menu does not
  // hand the menu over again.
  const archiveFrame = archiveMutation.mutate;

  // Only the caption of a published frame can be changed here; its video
  // cannot.
  const captionMutation = useMutation({
    mutationFn: (changes: { caption: string; coverTimeMs?: number }) =>
      postsApi.update(post.id, changes.caption, changes.coverTimeMs),
    onSuccess: (_saved, changes) => {
      setShowEditModal(false);
      // The image of a new cover is made in the background.
      if (changes.coverTimeMs !== undefined) {
        toast.success(t('frames.cover.pending'));
      }
      queryClient.invalidateQueries({ queryKey: queryKeys.frames() });
      queryClient.invalidateQueries({ queryKey: queryKeys.userFrames() });
      queryClient.invalidateQueries({ queryKey: queryKeys.feed() });
      queryClient.invalidateQueries({ queryKey: queryKeys.posts() });
      queryClient.invalidateQueries({ queryKey: queryKeys.post(post.id) });
    },
    onError: () => {
      toast.error(t('frames.caption_error'));
    },
  });

  // The menu opens the caption with the text the frame has at that moment.
  const captionRef = useRef(post.caption);
  useEffect(() => {
    captionRef.current = post.caption;
  }, [post.caption]);

  // The page passes a new save handler on every render. The menu reaches the
  // latest one through this ref, so that a new handler alone does not hand
  // the menu over again: handing it over makes the page render.
  const onSaveOpenRef = useRef(onSaveOpen);
  useEffect(() => {
    onSaveOpenRef.current = onSaveOpen;
  }, [onSaveOpen]);

  // Shares the frame on screen to one's story, as a card of the original;
  // read when the menu item is tapped, so the menu is handed over once.
  const canShareToStory = canOfferStoryShare(post);
  const shareToStoryRef = useRef(() => {});
  useEffect(() => {
    shareToStoryRef.current = () => {
      const route = storyStartRoute({
        elements: [buildPostElement(postStoryCard(post))],
      });
      navigate(route.to, route.options);
    };
  }, [post, navigate]);

  // The author's own template of the Frame, offered or not: only the
  // author is told whether it is on.
  const ownTemplate =
    post.studioTemplate?.isPublic !== undefined ? post.studioTemplate : null;
  const [templateOffered, setTemplateOffered] = useState(
    Boolean(ownTemplate?.isPublic),
  );
  // Follows the server's value whenever the Frame's data is fetched again.
  const serverOffered = Boolean(ownTemplate?.isPublic);
  useEffect(() => {
    setTemplateOffered(serverOffered);
  }, [serverOffered]);
  const toggleTemplate = useCallback(() => {
    if (!ownTemplate) return;
    const next = !templateOffered;
    studioTemplatesApi
      .update(ownTemplate.id, { isPublic: next })
      .then(() => {
        setTemplateOffered(next);
        // The Frame's cached data learns the change too.
        queryClient.invalidateQueries({ queryKey: queryKeys.frames() });
        queryClient.invalidateQueries({ queryKey: queryKeys.post(post.id) });
        toast.success(
          next
            ? t('post.menu.template_offered')
            : t('post.menu.template_stopped'),
        );
      })
      .catch(() => toast.error(t('post.menu.template_error')));
  }, [ownTemplate, templateOffered, t, queryClient, post.id]);

  // An ad: seen as the Frame is, opened as anything of it is.
  const frameRef = useRef<HTMLDivElement>(null);
  const recordAdOpened = useAdEvents(frameRef, post.ad);
  const { hideAdvertiser } = useHideAdvertiser();
  const isAd = Boolean(post.ad);
  const { profileId: authorId } = post;
  const authorName = post.profile.username ?? '';

  useEffect(() => {
    if (!isActive || !onRegisterMenuActions) return;

    onRegisterMenuActions({
      onEdit: () => {
        setEditCaption(captionRef.current || '');
        setEditCover(null);
        setShowEditModal(true);
      },
      onDelete: () => setShowDeleteModal(true),
      onReport: () => setShowReportModal(true),
      onWhy: () => setShowWhy(true),
      onHideAdvertiser: isAd
        ? () => hideAdvertiser({ profileId: authorId, username: authorName })
        : undefined,
      advertiser: authorName,
      onSave: () => onSaveOpenRef.current?.(),
      onPromote: canPromote ? () => setShowPromoteModal(true) : undefined,
      onArchive: () => archiveFrame(),
      onAddToStory: canShareToStory
        ? () => shareToStoryRef.current()
        : undefined,
      onToggleTemplate: ownTemplate ? toggleTemplate : undefined,
      templateOffered,
    });

    return () => onRegisterMenuActions(null);
  }, [
    isActive,
    onRegisterMenuActions,
    canPromote,
    isAd,
    hideAdvertiser,
    authorId,
    authorName,
    archiveFrame,
    canShareToStory,
    ownTemplate,
    toggleTemplate,
    templateOffered,
  ]);

  // When a library track is played over the video, its own sound is muted;
  // one with the song already mixed in keeps its sound.
  const libraryTrack = libraryTrackUrl(post);
  const isVideoMuted = !!libraryTrack || isMuted;
  const isVideoMutedRef = useRef(isVideoMuted);
  isVideoMutedRef.current = isVideoMuted;

  useEffect(() => {
    if (isPlaying && videoRef.current) {
      videoRef.current.muted = isVideoMutedRef.current;
      videoRef.current.currentTime = 0;
      videoRef.current.play().catch(() => {
        logger.log('Autoplay blocked, falling back to muted');
        setMuted(true);
        if (videoRef.current) {
          videoRef.current.muted = true;
          videoRef.current.play().catch(console.error);
        }
      });
      lastUpdateRef.current = Date.now();
      lastTimeRef.current = 0;
    } else if (videoRef.current) {
      videoRef.current.pause();
      if (watchTimeRef.current > 1) {
        creatorApi.trackFrameWatch(post.id, watchTimeRef.current);
        watchTimeRef.current = 0;
      }
    }
  }, [isPlaying, post.id, setMuted]);

  // The sound goes on and off where the video is, without starting it again.
  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = isVideoMuted;
  }, [isVideoMuted]);

  useSyncedLibraryAudio({
    enabled: isPlaying,
    trackUrl: libraryTrack,
    audioStartMs: post.audioStartMs,
    isMuted,
    videoRef,
  });

  useEffect(() => {
    return () => {
      videoRef.current?.pause();
    };
  }, []);

  // The short timers that end a tap animation. They are cancelled when the
  // frame leaves the screen, so none of them runs on a frame that is gone.
  const animationTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const later = useCallback((run: () => void, ms: number) => {
    const id = setTimeout(() => {
      animationTimers.current.delete(id);
      run();
    }, ms);
    animationTimers.current.add(id);
  }, []);
  useEffect(() => {
    const timers = animationTimers.current;
    return () => {
      for (const id of timers) clearTimeout(id);
      timers.clear();
    };
  }, []);

  useEffect(() => {
    if (!isPlaying) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement?.tagName === 'INPUT' ||
        document.activeElement?.tagName === 'TEXTAREA'
      ) {
        return;
      }

      if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        if (videoRef.current) {
          if (videoRef.current.paused) {
            videoRef.current.play();
            setShowPlayAnim('play');
          } else {
            videoRef.current.pause();
            setShowPlayAnim('pause');
          }
          later(() => setShowPlayAnim(null), 800);
        }
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        toggleMute();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isPlaying, toggleMute, later]);

  const handleTimeUpdate = () => {
    if (!videoRef.current) return;
    const current = videoRef.current.currentTime;

    if (videoRef.current.duration) {
      setProgress((current / videoRef.current.duration) * 100);
      setDuration(videoRef.current.duration);
    }

    if (current < lastTimeRef.current - 1) {
      creatorApi.trackFrameLoop(post.id);
    }

    const now = Date.now();
    const diff = (now - lastUpdateRef.current) / 1000;
    if (diff > 0 && diff < 2) {
      watchTimeRef.current += diff;
    }

    lastUpdateRef.current = now;
    lastTimeRef.current = current;

    if (watchTimeRef.current >= 10) {
      creatorApi.trackFrameWatch(post.id, watchTimeRef.current);
      watchTimeRef.current = 0;
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!videoRef.current || !duration) return;
    const newTime = (Number(e.target.value) / 100) * duration;
    videoRef.current.currentTime = newTime;
    setProgress(Number(e.target.value));
  };

  // Kept across renders: the player reports its position several times a
  // second, and each report redraws the frame between one tap and the next.
  const clickTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (clickTimeout.current !== null) clearTimeout(clickTimeout.current);
    };
  }, []);

  const handleVideoClick = () => {
    if (clickTimeout.current !== null) {
      clearTimeout(clickTimeout.current);
      clickTimeout.current = null;
      handleDoubleTap();
    } else {
      clickTimeout.current = setTimeout(() => {
        clickTimeout.current = null;
        if (!videoRef.current) return;
        if (videoRef.current.paused) {
          videoRef.current.play().catch(console.error);
          setShowPlayAnim('play');
        } else {
          videoRef.current.pause();
          setShowPlayAnim('pause');
        }
        later(() => setShowPlayAnim(null), 800);
      }, 180);
    }
  };

  // Two taps give a like and never take one away: on a frame already
  // liked they only show the heart.
  const likeFromTaps = async () => {
    const likeKey = queryKeys.like(post.id);
    type LikeCheck = Awaited<ReturnType<typeof likesApi.check>>;
    try {
      const known = await queryClient.ensureQueryData<LikeCheck>({
        queryKey: likeKey,
        queryFn: () => likesApi.check(post.id),
      });
      if (known?.data?.liked) return;

      await queryClient.cancelQueries({ queryKey: likeKey });
      queryClient.setQueryData<LikeCheck>(
        likeKey,
        (old) => ({ ...old, data: { liked: true } }) as LikeCheck,
      );
      setLikesCount((prev) => prev + 1);
      try {
        const result = await likesApi.toggle(post.id);
        // The like was already there and the screen did not know: put it back.
        if (result?.data?.liked === false) await likesApi.toggle(post.id);
      } catch (error) {
        queryClient.setQueryData(likeKey, known);
        setLikesCount((prev) => prev - 1);
        throw error;
      }
    } catch (error) {
      logger.error('Failed to like the frame', error);
    } finally {
      queryClient.invalidateQueries({ queryKey: likeKey });
    }
  };

  const handleDoubleTap = async () => {
    setShowHeartAnim(true);
    later(() => setShowHeartAnim(false), 1000);
    void likeFromTaps();
    if (Capacitor.isNativePlatform()) {
      await Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {});
    }
  };

  const follow = useFrameFollow(post, profile?.id === post.profileId);
  const videoMedia = post.media?.find((m) => m.type === 'video') ||
    post.media?.[0] || { url: '' };
  const chosenCoverMs =
    (videoMedia as { coverTimeMs?: number | null }).coverTimeMs ?? null;

  return (
    <div
      ref={frameRef}
      // Before the link answers: its author, a mention, the page of an ad.
      onClickCapture={(e) => {
        const target = e.target as HTMLElement;
        if (e.currentTarget.contains(target) && target.closest('a[href]')) {
          recordAdOpened();
        }
      }}
      className="w-full h-full bg-black relative flex items-center justify-center snap-start rounded-[20px] overflow-hidden group"
    >
      <button
        type="button"
        className="absolute inset-0 w-full h-full border-none p-0 z-10 focus:outline-none bg-transparent"
        onClick={handleVideoClick}
        disabled={isCovered}
        aria-label={t('frames.playback_area')}
      >
        <HlsVideoPlayer
          ref={videoRef}
          src={videoMedia.url}
          hlsUrl={
            videoMedia.standardUrl?.endsWith('.m3u8')
              ? videoMedia.standardUrl
              : undefined
          }
          className={`w-full h-full object-cover bg-black rounded-[20px] transition-all duration-300 ${isCovered ? SENSITIVE_BLUR : ''}`}
          loop
          playsInline
          muted={isVideoMuted}
          isNext={isNext}
          onTimeUpdate={handleTimeUpdate}
          onLoadedMetadata={() => setDuration(videoRef.current?.duration || 0)}
        >
          <track kind="captions" />
        </HlsVideoPlayer>

        {showHeartAnim && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-30">
            <Heart
              size={120}
              className="fill-brand-secondary text-brand-secondary opacity-0 animate-heart-pop drop-shadow-[0_0_25px_rgba(var(--brand-primary-rgb),0.6)]"
            />
          </div>
        )}

        {showPlayAnim && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-30">
            <div className="bg-black/40 backdrop-blur-md rounded-full p-5 animate-out fade-out zoom-out duration-500">
              {showPlayAnim === 'play' ? (
                <Play size={40} className="text-white fill-white" />
              ) : (
                <Pause size={40} className="text-white fill-white" />
              )}
            </div>
          </div>
        )}
      </button>
      {isCovered && <SensitiveCover onReveal={() => setRevealed(true)} />}

      <div className="absolute top-4 right-4 z-30 pointer-events-auto">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            toggleMute();
          }}
          aria-label={isMuted ? t('frames.unmute') : t('frames.mute')}
          className="w-11 h-11 bg-black/40 backdrop-blur-md rounded-full flex items-center justify-center text-white hover:bg-black/60 transition-colors"
        >
          {isMuted ? <VolumeX size={18} /> : <Volume2 size={18} />}
        </button>
      </div>

      {/* An ad has more written over it. */}
      <div
        className={`absolute bottom-0 left-0 right-0 ${post.ad ? 'h-3/5' : 'h-2/5'} bg-linear-to-t from-black/80 via-black/40 to-transparent pointer-events-none z-10`}
      />

      <FrameOverlayInfo
        post={post}
        follow={follow}
        isCaptionExpanded={isCaptionExpanded}
        onCaptionExpandedChange={setIsCaptionExpanded}
        onWhy={() => setShowWhy(true)}
        onAdOpen={recordAdOpened}
      />

      <FrameActionRail
        post={post}
        likesCount={likesCount}
        isBookmarked={isBookmarked}
        onLikeToggle={(newLiked) => {
          setLikesCount((prev) => (newLiked ? prev + 1 : prev - 1));
        }}
        onCommentsOpen={() => {
          recordAdOpened();
          onCommentsOpen?.();
        }}
        onShareOpen={() => onShareOpen?.()}
        onBookmarkOpen={() => onSaveOpen?.()}
        onMenuToggle={() => onMenuOpen?.()}
        menuButtonRef={menuButtonRef}
      />

      {/* A long one, as the recording of a live is, always shows where it
          is, with room for a finger to move it. */}
      <div
        className={`absolute bottom-0 left-0 right-0 z-30 transition-opacity duration-300 pointer-events-auto ${
          duration > LONG_VIDEO_SECONDS
            ? 'h-5'
            : 'h-1.5 opacity-0 group-hover:opacity-100'
        }`}
      >
        <input
          type="range"
          min="0"
          max="100"
          step="any"
          value={progress}
          onChange={handleSeek}
          className="w-full absolute inset-0 min-h-0 opacity-0 cursor-pointer z-40"
          aria-label={t('frames.progress')}
        />
        <div className="absolute bottom-0 left-0 right-0 h-1 bg-white/20">
          <div
            className="h-full bg-white relative drop-shadow-[0_0_8px_rgba(255,255,255,0.8)]"
            style={{ width: `${progress}%` }}
          >
            <div className="absolute right-0 top-1/2 -translate-y-1/2 w-3 h-3 bg-white rounded-full shadow-[0_0_10px_rgba(255,255,255,1)] scale-0 group-hover:scale-100 transition-transform" />
          </div>
        </div>
      </div>

      {post.ad && (
        <WhyAdDialog
          ad={post.ad}
          isOpen={showWhy}
          onClose={() => setShowWhy(false)}
        />
      )}
      {showWhy && !post.ad && (
        <WhySeeingDialog
          post={post}
          place={isLinked ? undefined : 'FRAMES'}
          isOpen={showWhy}
          onClose={() => setShowWhy(false)}
        />
      )}
      <ReportModal
        isOpen={showReportModal}
        onClose={() => setShowReportModal(false)}
        targetType="POST"
        targetId={post.id}
      />
      <EditCaptionDialog
        isOpen={showEditModal}
        onClose={() => setShowEditModal(false)}
        caption={editCaption}
        onCaptionChange={setEditCaption}
        onSubmit={(e) => {
          e.preventDefault();
          captionMutation.mutate({
            caption: editCaption,
            ...(editCover !== null && { coverTimeMs: editCover }),
          });
        }}
        isSaving={captionMutation.isPending}
      >
        {videoMedia.url && (
          <FrameCoverPicker
            src={videoMedia.url}
            valueMs={editCover ?? chosenCoverMs}
            onChange={setEditCover}
          />
        )}
      </EditCaptionDialog>
      <ConfirmModal
        isOpen={showDeleteModal}
        onClose={() => setShowDeleteModal(false)}
        onConfirm={() => deleteMutation.mutate()}
        title={t('frames.delete_title')}
        message={t('frames.delete_message')}
        confirmText={
          deleteMutation.isPending
            ? t('frames.delete_pending')
            : t('frames.delete_confirm')
        }
        cancelText={t('common.cancel')}
        isDestructive
      />
      {showPromoteModal && (
        <Suspense fallback={null}>
          <PromoteModal
            post={post}
            onClose={() => setShowPromoteModal(false)}
            onToast={(msg: string, type: 'success' | 'error') => {
              if (type === 'success') toast.success(msg);
              else toast.error(msg);
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
