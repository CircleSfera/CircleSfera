import { ADS_BETWEEN_STORIES_MAX } from '@circlesfera/shared';
import { useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  Eye,
  Heart,
  PlusCircle,
  Send,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { STORY_MAX_DURATION_SEC } from '../constants/uploadLimits';
import { useAdEvents } from '../hooks/useAdEvents';
import { useShownPromotion } from '../hooks/usePromotionEvents';
import { usePromotionsOnSale } from '../hooks/usePromotionsOnSale';
import { useStoryPlayback } from '../hooks/useStoryPlayback';
import { useStoryPress } from '../hooks/useStoryPress';
import { chatApi, storiesApi } from '../services';
import { feedApi } from '../services/feed.service';
import { useAuthStore } from '../stores/authStore';
import type { Story, UserWithProfile } from '../types';
import { apiErrorCode } from '../utils/apiErrorMessage';
import { logger } from '../utils/logger';
import { useTabLeftBehind } from '../utils/sharedSession';
import { adPlaces, payerOf, withAds } from '../utils/storyAds';
import { firstToSee, storiesOfPerson } from '../utils/storyOrder';
import { placementOf, placementOfSticker } from '../utils/storySticker';
import { parseFilter } from '../utils/styleUtils';
import HlsVideoPlayer from './common/HlsVideoPlayer';
import { CountdownWidget } from './interactive/CountdownWidget';
import {
  HashtagSticker,
  LocationSticker,
  MentionSticker,
} from './interactive/HashtagSticker';
import {
  LinkLeaveSheet,
  LinkSticker,
  type StoryLink,
} from './interactive/LinkLeaveSheet';
import { MusicSticker } from './interactive/MusicSticker';
import { PlacedSticker } from './interactive/PlacedSticker';
import { PollWidget } from './interactive/PollWidget';
import { QnaWidget } from './interactive/QnaWidget';
import { QuizWidget } from './interactive/QuizWidget';
import {
  type SharedPostCard,
  SharedPostSticker,
} from './interactive/SharedPostSticker';
import { SliderWidget } from './interactive/SliderWidget';
import { RESULT_KINDS } from './interactive/StickerResultsCard';
import { StoryDeleteConfirm } from './StoryDeleteConfirm';
import { StoryViewersSheet } from './StoryViewersSheet';
import {
  StoryAdFooter,
  StoryPaidHeader,
  StoryPaidMenuButton,
  type StoryPaidPanel,
  StoryPaidPanels,
} from './story/StoryAdParts';
import { buildMentionElement } from './story/storyComposer.append';
import { storyStartRoute } from './story/storyStart';
import UserAvatar from './UserAvatar';
import { Button } from './ui';
import VerificationBadge, { type VerificationLevel } from './VerificationBadge';

// Loaded when it is opened: few who watch stories promote one.
const PromoteModal = lazy(() => import('./creator/PromoteModal'));

const STORY_IMAGE_DURATION_MS = 5000;
/** How often it is checked that something is still being written, in ms. */
const WRITING_CHECK_MS = 300;

// Tailwind reads class names whole from the source, so the sizes are written
// out in full.
/**
 * The story on a phone, as in its editor: as wide as the screen, unless the
 * screen is shorter than 9:16 under its safe area.
 */
const STORY_WIDTH =
  'w-[min(100vw,calc((100dvh-env(safe-area-inset-top,0px))*9/16))]';
/** What the story leaves under it on a phone; the reply may need more. */
const FOOTER_HEIGHT =
  'min-h-[calc(100dvh-env(safe-area-inset-top,0px)-100vw*16/9)]';
/** The shade behind the reply, only where the reply is over the story. */
const FOOTER_SHADE_HEIGHT =
  'h-[clamp(0px,calc(8rem-(100dvh-env(safe-area-inset-top,0px)-100vw*16/9)),8rem)]';
/** The picture of a story fills its frame; the fingers go to what is over it. */
const PICTURE =
  'absolute inset-0 z-10 w-full h-full object-cover pointer-events-none select-none';

/** Whether something is written there, which needs its own menu and focus. */
const isTextField = (target: EventTarget | null) =>
  target instanceof HTMLTextAreaElement ||
  (target instanceof HTMLInputElement && target.type !== 'range');

const getRelativeTime = (dateValue: string | Date | number) => {
  const diffMins = Math.floor(
    (Date.now() - new Date(dateValue).getTime()) / 60000,
  );
  if (diffMins < 60) return `${Math.max(1, diffMins)}m`;
  return `${Math.floor(diffMins / 60)}h`;
};

interface StoryViewerProps {
  stories: Story[];
  initialIndex: number;
  onClose: () => void;
  /**
   * Whether ads and promoted stories may play between one person's stories and
   * the next's.
   */
  adsBetween?: boolean;
}

export default function StoryViewer({
  stories: opened,
  initialIndex,
  onClose,
  adsBetween = false,
}: StoryViewerProps) {
  const { t } = useTranslation();
  const profile = useAuthStore((state) => state.profile);
  const queryClient = useQueryClient();

  // The stories, with the ads and the promoted stories between them once they
  // have come. What is open over one of these.
  const [withThem, setWithThem] = useState<{ of: Story[]; all: Story[] }>();
  const stories = withThem?.of === opened ? withThem.all : opened;
  const [paidPanel, setPaidPanel] = useState<StoryPaidPanel | null>(null);
  // Who was hidden with all they pay for: it is passed over both ways. What is
  // paid for is never the first nor the last, nor next to another.
  const hiddenPayers = useRef(new Set<string>());
  const isPassedOver = (story: Story) =>
    hiddenPayers.current.has(payerOf(story) ?? '');

  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [viewers, setViewers] = useState<UserWithProfile[]>([]);
  const [showPromote, setShowPromote] = useState(false);
  const [showViewers, setShowViewers] = useState(false);
  const [isLoadingViewers, setIsLoadingViewers] = useState(false);
  const [reactions, setReactions] = useState<
    { reaction: string; profileId: string; profile?: { username?: string } }[]
  >([]);
  const [replyText, setReplyText] = useState('');
  const [isSendingReply, setIsSendingReply] = useState(false);
  const [messageSent, setMessageSent] = useState(false);
  // "Sent" is shown for a moment, or until the viewer is closed.
  useEffect(() => {
    if (!messageSent) return;
    const timer = setTimeout(() => setMessageSent(false), 3000);
    return () => clearTimeout(timer);
  }, [messageSent]);
  const [durationById, setDurationById] = useState<Record<string, number>>({});

  // Floating reactions system
  const [particles, setParticles] = useState<
    { id: number; x: number; y: number; emoji: string }[]
  >([]);
  const particleIdCounter = useRef(0);

  // A link of the story being opened: the story waits meanwhile.
  const [leaving, setLeaving] = useState<StoryLink | null>(null);
  const isModalOpen =
    showDeleteConfirm ||
    showPromote ||
    showViewers ||
    leaving !== null ||
    paidPanel !== null;
  // Writing a reply, or the answer to a question.
  const [isWriting, setIsWriting] = useState(false);
  const press = useStoryPress((side) => {
    if (side === 'left') handlePrev();
    else handleNext();
  });
  // Nobody sees it under the notice of a tab left behind.
  const isLeft = useTabLeftBehind((state) => state.now !== null);
  const isWaiting = isModalOpen || isWriting || press.isHeld || isLeft;

  const resolveStoryDurationMs = (story: Story | undefined): number => {
    if (!story) return STORY_IMAGE_DURATION_MS;
    if (story.mediaType !== 'video') return STORY_IMAGE_DURATION_MS;
    return (
      durationById[story.id] ?? Math.min(15_000, STORY_MAX_DURATION_SEC * 1000)
    );
  };

  const {
    currentIndex,
    progress,
    isMuted,
    setIsMuted,
    handleNext,
    handlePrev,
  } = useStoryPlayback({
    totalStories: stories.length,
    initialIndex,
    onClose,
    storyDuration: STORY_IMAGE_DURATION_MS,
    getDurationMs: (index) => resolveStoryDurationMs(stories[index]),
    getAudioClip: (index) => {
      const story = stories[index];
      if (!story?.audio?.url) return null;
      return {
        url: story.audio.url,
        startMs: story.audioStartMs ?? 0,
        windowMs: resolveStoryDurationMs(story),
      };
    },
    // Going on to another person starts at their first story not seen.
    getNextIndex: (index) => {
      const next = isPassedOver(stories[index + 1]) ? index + 2 : index + 1;
      if (stories[next].profileId === stories[index].profileId) return next;
      const { end } = storiesOfPerson(stories, next);
      return next + firstToSee(stories.slice(next, end));
    },
    getPreviousIndex: (index) =>
      isPassedOver(stories[index - 1]) ? index - 2 : index - 1,
    isPausedOverride: isWaiting,
  });

  const currentStory = stories[currentIndex];
  const adPost = currentStory?.adPost;
  // An ad, or a story someone paid to promote, which is a story in all else.
  const isPaid = !!currentStory && payerOf(currentStory) !== undefined;
  const paidFrame = useRef<HTMLDivElement>(null);
  const recordAdOpened = useAdEvents(paidFrame, adPost?.ad);
  const recordPromotionOpened = useShownPromotion(
    paidFrame,
    currentStory?.isPromoted ? currentStory.promotionId : undefined,
  );

  // Asked for once, as the stories open; without them they play all the same.
  const places = adsBetween
    ? Math.min(adPlaces(opened, initialIndex).length, ADS_BETWEEN_STORIES_MAX)
    : 0;
  const indexNow = useRef(currentIndex);
  indexNow.current = currentIndex;
  useEffect(() => {
    if (places === 0) return;
    let closed = false;
    // Those that play first come first: a list that is too long is cut.
    const watching = [
      ...opened.slice(initialIndex),
      ...opened.slice(0, initialIndex),
    ].map(({ id }) => id);
    feedApi
      .getBetweenStories(places, watching)
      .then((ads) => {
        if (closed) return;
        const all = withAds(opened, initialIndex, ads, indexNow.current);
        setWithThem({ of: opened, all });
      })
      .catch((error) => logger.error('No ads between the stories', error));
    return () => {
      closed = true;
    };
  }, [opened, initialIndex, places]);

  // Of an ad the video keeps its own sound, unless a track plays over it. A
  // phone that does not let it start with sound starts it without, and what
  // comes after the ad has its sound again unless the person chose otherwise.
  const mutedForAd = useRef(false);
  const toggleSound = () => {
    mutedForAd.current = false;
    setIsMuted(!isMuted);
  };
  useEffect(() => {
    if (!adPost) return;
    const video = videos.current.get(currentStory.id);
    video?.play().catch((error) => {
      // One refused without sound too is not for its sound.
      if (error?.name !== 'NotAllowedError' || video.muted) return;
      mutedForAd.current = true;
      setIsMuted(true);
      video.muted = true;
      video.play().catch((e) => logger.error('Story playback failed', e));
    });
    return () => {
      if (mutedForAd.current) setIsMuted(false);
      mutedForAd.current = false;
    };
  }, [adPost, currentStory, setIsMuted]);
  // The bars and the count are of the person whose story shows.
  const person = storiesOfPerson(stories, currentIndex);

  // A field that goes away with the focus, as the one of a question once it is
  // answered, does not say it lost it.
  useEffect(() => {
    if (!isWriting) return;
    const timer = setInterval(() => {
      if (!isTextField(document.activeElement)) setIsWriting(false);
    }, WRITING_CHECK_MS);
    return () => clearInterval(timer);
  }, [isWriting]);

  // A video waits with its story. Kept by story: the one before is still
  // leaving the screen when the next one comes in.
  const videos = useRef(new Map<string, HTMLVideoElement>());
  const waitingVideo = useRef<HTMLVideoElement | undefined>(undefined);
  const currentId = currentStory?.id;
  useEffect(() => {
    if (isWaiting) {
      waitingVideo.current = videos.current.get(currentId ?? '');
      waitingVideo.current?.pause();
      return;
    }
    waitingVideo.current
      ?.play()
      .catch((e) => logger.error('Story playback failed', e));
    waitingVideo.current = undefined;
  }, [isWaiting, currentId]);
  const isOwner = profile?.id === currentStory?.profileId;
  // Offered as a post of one's own is, while the story is shown to everyone:
  // one that ended may still play here, in a highlight or in the archive.
  const mayPromote = usePromotionsOnSale();
  const canPromote =
    mayPromote &&
    isOwner &&
    !isPaid &&
    !currentStory.isCloseFriendsOnly &&
    (currentStory.scheduledStatus ?? 'PUBLISHED') === 'PUBLISHED' &&
    new Date(currentStory.expiresAt).getTime() > Date.now();

  // Probe video duration for the active story (and prefetch neighbors lightly).
  useEffect(() => {
    const story = stories[currentIndex];
    if (story?.mediaType !== 'video') return;
    if (durationById[story.id]) return;

    const video = document.createElement('video');
    video.preload = 'metadata';
    video.src = story.url;
    const onLoaded = () => {
      const ms = Math.round((video.duration || 0) * 1000);
      if (!Number.isFinite(ms) || ms <= 0) return;
      const clamped = Math.min(
        Math.max(1000, ms),
        STORY_MAX_DURATION_SEC * 1000,
      );
      setDurationById((prev) =>
        prev[story.id] === clamped ? prev : { ...prev, [story.id]: clamped },
      );
    };
    video.addEventListener('loadedmetadata', onLoaded);
    return () => {
      video.removeEventListener('loadedmetadata', onLoaded);
      video.src = '';
    };
  }, [currentIndex, stories, durationById]);

  // Safeguard
  useEffect(() => {
    if (!currentStory) onClose();
  }, [currentStory, onClose]);

  // Mark as viewed
  useEffect(() => {
    let viewed = false;
    if (currentStory && !currentStory.adPost && !isOwner && !viewed) {
      storiesApi
        .markViewed(currentStory.id)
        .then(() => queryClient.invalidateQueries({ queryKey: ['stories'] }))
        .catch(console.error);
      viewed = true;
    }
  }, [currentStory, isOwner, queryClient]);

  // Fetch Reactions
  useEffect(() => {
    if (currentStory && !currentStory.adPost) {
      storiesApi
        .getReactions(currentStory.id)
        .then((res) =>
          setReactions(
            res.data.data.map(
              (r: {
                reaction: string;
                profileId: string;
                profile?: { username?: string };
              }) => ({
                reaction: r.reaction,
                profileId: r.profileId,
                profile: r.profile,
              }),
            ),
          ),
        )
        .catch(console.error);
    }
  }, [currentStory]);

  // The timers that clear reaction particles stop with the viewer, so none
  // updates it after it has closed.
  const particleTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(
    () => () => {
      for (const timer of particleTimers.current) clearTimeout(timer);
    },
    [],
  );

  const triggerReactionAnimation = (emoji: string) => {
    const newParticles = Array.from({ length: 12 }).map(() => ({
      id: particleIdCounter.current++,
      x: Math.random() * 100 - 50,
      y: Math.random() * 40,
      emoji,
    }));
    setParticles((prev) => [...prev, ...newParticles]);
    const timer = setTimeout(() => {
      particleTimers.current = particleTimers.current.filter(
        (t) => t !== timer,
      );
      setParticles((prev) =>
        prev.filter((p) => !newParticles.find((np) => np.id === p.id)),
      );
    }, 2000);
    particleTimers.current.push(timer);
  };

  // A story may end, or be taken down, while it is on screen: someone who
  // reacts to it or answers it then is told why nothing was sent.
  const tellIfGone = (error: unknown) => {
    if (apiErrorCode(error) === 'STORY_NOT_FOUND') {
      toast.error(t('errors.codes.STORY_NOT_FOUND'), { id: 'story-gone' });
    }
  };

  const handleLike = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      triggerReactionAnimation('❤️');
      await storiesApi.addReaction(currentStory.id, '❤️');
      const res = await storiesApi.getReactions(currentStory.id);
      setReactions(
        res.data.data.map(
          (r: {
            reaction: string;
            profileId: string;
            profile?: { username?: string };
          }) => ({
            reaction: r.reaction,
            profileId: r.profileId,
            profile: r.profile,
          }),
        ),
      );
    } catch (error) {
      logger.error('Failed to toggle like', error);
      tellIfGone(error);
    }
  };

  const handleSendReply = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // The one this was written in: the next story has its own.
    const field = e.currentTarget.querySelector('input');
    if (!replyText.trim() || isSendingReply) return;

    setIsSendingReply(true);
    try {
      await chatApi.sendMessage({
        recipientId: currentStory.profile.id,
        content: replyText,
        storyId: currentStory.id,
      });
      setReplyText('');
      setMessageSent(true);
      // Nothing more is being written: the story goes on.
      field?.blur();
    } catch (error) {
      logger.error('Failed to send story reply', error);
      // Someone who takes no message requests cannot get a first reply.
      if (apiErrorCode(error) === 'MESSAGE_REQUESTS_OFF') {
        toast.error(t('errors.codes.MESSAGE_REQUESTS_OFF'));
      }
      tellIfGone(error);
    } finally {
      setIsSendingReply(false);
    }
  };

  const confirmDelete = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    try {
      await storiesApi.delete(currentStory.id);
      queryClient.invalidateQueries({ queryKey: ['stories'] });
      queryClient.invalidateQueries({ queryKey: ['my-stories'] });
      onClose();
    } catch (error) {
      logger.error('Failed to delete story:', error);
      toast.error(t('story.delete_error'));
      setShowDeleteConfirm(false);
    }
  };

  const handleShowViewers = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setShowViewers(true);
    setIsLoadingViewers(true);

    try {
      const viewsRes = await storiesApi.getViews(currentStory.id);
      setViewers(viewsRes.data.data);
    } catch (error) {
      logger.error('Failed to load story insights', error);
    } finally {
      setIsLoadingViewers(false);
    }
  };

  // The stickers whose results the author reads in the viewers sheet.
  const resultStickers = (currentStory?.stickers ?? []).filter((s) =>
    RESULT_KINDS.has(s.kind),
  );

  // Someone mentioned in a story may add it to their own: its picture as the
  // background and a mention of its author. Not a story for close friends,
  // whose picture is not for everyone.
  const navigate = useNavigate();
  const isMentioned =
    !isOwner &&
    !!profile?.id &&
    (currentStory?.stickers ?? []).some(
      (s) => s.kind === 'MENTION' && s.settings.profileId === profile.id,
    );
  const canAddToStory = isMentioned && !currentStory?.isCloseFriendsOnly;
  const handleAddToStory = () => {
    if (!currentStory) return;
    const picture =
      currentStory.mediaType === 'video'
        ? currentStory.thumbnailUrl
        : currentStory.standardUrl || currentStory.url;
    const route = storyStartRoute({
      elements: [
        {
          ...buildMentionElement({
            id: currentStory.profileId,
            username: currentStory.profile.username,
          }),
          // Under the middle, where the picture says the least.
          y: 220,
        },
      ],
      backgroundUrl: picture || undefined,
    });
    navigate(route.to, route.options);
  };

  if (!currentStory) return null;

  const modalContent = (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only hears what its fields and its picture do
    <div
      // A long press stops the story: the phone does not offer to save or
      // share its picture.
      className="beside-sidebar fixed inset-0 z-50 bg-surface-base flex items-center justify-center overflow-hidden [-webkit-touch-callout:none]"
      data-content-shell="playback"
      onContextMenu={(e) => {
        if (!isTextField(e.target)) e.preventDefault();
      }}
      onFocus={(e) => {
        if (isTextField(e.target)) setIsWriting(true);
      }}
      onBlur={(e) => {
        if (isTextField(e.target)) setIsWriting(false);
      }}
    >
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {adPost?.ad
          ? t('post.ad.advertiser', { name: adPost.ad.advertiser })
          : t('story.position', {
              current: currentIndex - person.start + 1,
              total: person.end - person.start,
              username: currentStory.profile?.username,
            })}
        {isPaid && !adPost && `. ${t('post.header.promoted')}`}
      </div>
      {/* Desktop: the app's flat base colour. Phones: the story itself,
          blurred and dimmed. */}
      <div className="absolute inset-0 z-0 md:hidden">
        <AnimatePresence mode="wait">
          <motion.div
            key={currentStory.id}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.8 }}
            className="absolute inset-0"
          >
            {(() => {
              const { className, style } = parseFilter(currentStory.filter);
              const bgUrl =
                currentStory.thumbnailUrl ||
                currentStory.standardUrl ||
                currentStory.url;
              return currentStory.mediaType === 'video' ? (
                <HlsVideoPlayer
                  src={currentStory.url}
                  hlsUrl={currentStory.standardUrl || undefined}
                  className={`w-full h-full object-cover blur-3xl opacity-40 scale-125 ${className}`}
                  style={style}
                  muted
                />
              ) : (
                <img
                  src={bgUrl}
                  alt=""
                  aria-hidden
                  className={`w-full h-full object-cover blur-3xl opacity-40 scale-125 ${className}`}
                  style={style}
                />
              );
            })()}
          </motion.div>
        </AnimatePresence>
        <div className="absolute inset-0 bg-black/60" />
      </div>
      {/* Center content */}
      <div className="absolute inset-0 flex items-center justify-center z-10 md:p-8">
        <AnimatePresence mode="popLayout" custom={currentIndex}>
          <motion.div
            key={currentStory.id}
            initial={{ opacity: 0, scale: 0.95, x: 100 }}
            animate={{ opacity: 1, scale: 1, x: 0 }}
            exit={{ opacity: 0, scale: 0.95, x: -100 }}
            transition={{ type: 'spring', damping: 25, stiffness: 200 }}
            // Before a link of what is paid for answers: its author, or where
            // it leads.
            onClickCapture={(e) => {
              if (!(e.target as HTMLElement).closest('a[href]')) return;
              recordAdOpened();
              recordPromotionOpened();
            }}
            className="relative flex w-full h-full flex-col items-center pt-[env(safe-area-inset-top,0px)] md:w-auto md:h-[88vh] md:max-h-187 md:aspect-9/16 md:pt-0 md:mx-auto"
          >
            {/* The story whole, 9:16, as its editor showed it: on a phone it
                starts under the safe area, and what is left of the screen
                holds the reply. */}
            <div
              ref={isPaid ? paidFrame : undefined}
              data-testid="story-frame"
              className={`relative isolate shrink-0 overflow-hidden bg-black ${STORY_WIDTH} aspect-9/16 md:aspect-auto md:h-full md:w-full md:rounded-xl md:ring-1 md:ring-white/10 md:shadow-2xl`}
            >
              {/* The picture of an ad was not made for this shape: it shows
                  whole, over itself blurred. */}
              {adPost && (
                <img
                  src={currentStory.thumbnailUrl || currentStory.url}
                  alt=""
                  aria-hidden
                  className="absolute inset-0 h-full w-full scale-110 object-cover opacity-50 blur-2xl"
                />
              )}
              {(() => {
                const { className, style } = parseFilter(currentStory.filter);
                const picture = adPost
                  ? PICTURE.replace('object-cover', 'object-contain')
                  : PICTURE;
                return currentStory.mediaType === 'video' ? (
                  <>
                    <HlsVideoPlayer
                      ref={(video) => {
                        if (video) videos.current.set(currentStory.id, video);
                        else videos.current.delete(currentStory.id);
                      }}
                      src={currentStory.url}
                      hlsUrl={currentStory.standardUrl || undefined}
                      className={`${picture} ${className}`}
                      style={style}
                      autoPlay
                      muted={!adPost || isMuted || !!currentStory.audio}
                      playsInline
                      // It may load, and start, while its story waits.
                      onPlay={(e) => {
                        if (!isWaiting) return;
                        waitingVideo.current = e.currentTarget;
                        e.currentTarget.pause();
                      }}
                    />
                    {/* Until the server joins them, what was painted shows
                        over the video, as the editor had them. */}
                    {currentStory.overlayUrl ? (
                      <img
                        src={currentStory.overlayUrl}
                        alt=""
                        draggable={false}
                        data-testid="story-layer"
                        className={PICTURE}
                      />
                    ) : null}
                  </>
                ) : (
                  <img
                    src={currentStory.standardUrl || currentStory.url}
                    srcSet={
                      currentStory.standardUrl
                        ? `${currentStory.standardUrl} 1080w, ${currentStory.url} 1920w`
                        : undefined
                    }
                    sizes="(max-width: 768px) 100vw, 500px"
                    alt={t('common.alt.story')}
                    draggable={false}
                    className={`${picture} ${className}`}
                    style={style}
                    loading="eager"
                  />
                );
              })()}

              {/* Deeper over what is paid for: that it is has to be read over
                  any picture. */}
              <div
                className={`absolute inset-x-0 top-0 ${
                  isPaid ? 'h-40' : 'h-24'
                } bg-linear-to-b from-black/80 via-black/40 to-transparent pointer-events-none z-20`}
              />
              <div
                className={`absolute inset-x-0 bottom-0 ${
                  // An ad has more written over it.
                  adPost ? 'h-1/2' : `${FOOTER_SHADE_HEIGHT} md:h-32`
                } bg-linear-to-t from-black/90 via-black/50 to-transparent pointer-events-none z-20`}
              />

              {currentStory.stickers?.length
                ? // The stickers of the story, live where they were placed.
                  currentStory.stickers.map((sticker) =>
                    sticker.kind === 'POLL' ? (
                      <PlacedSticker
                        key={sticker.id}
                        placement={placementOfSticker(sticker)}
                        onPointerDown={press.onSticker}
                      >
                        <PollWidget stickerId={sticker.id} />
                      </PlacedSticker>
                    ) : sticker.kind === 'QUIZ' ? (
                      <PlacedSticker
                        key={sticker.id}
                        placement={placementOfSticker(sticker)}
                        onPointerDown={press.onSticker}
                      >
                        <QuizWidget stickerId={sticker.id} />
                      </PlacedSticker>
                    ) : sticker.kind === 'SLIDER' ? (
                      <PlacedSticker
                        key={sticker.id}
                        placement={placementOfSticker(sticker)}
                        onPointerDown={press.onSticker}
                      >
                        <SliderWidget stickerId={sticker.id} />
                      </PlacedSticker>
                    ) : sticker.kind === 'COUNTDOWN' ? (
                      <PlacedSticker
                        key={sticker.id}
                        placement={placementOfSticker(sticker)}
                        onPointerDown={press.onSticker}
                      >
                        <CountdownWidget
                          stickerId={sticker.id}
                          isAuthor={isOwner}
                        />
                      </PlacedSticker>
                    ) : sticker.kind === 'MUSIC' && sticker.settings.title ? (
                      // Its sound is turned on and off with the story going on.
                      <PlacedSticker
                        key={sticker.id}
                        placement={placementOfSticker(sticker)}
                        fitContent
                      >
                        <MusicSticker
                          track={{
                            title: String(sticker.settings.title),
                            artist: String(sticker.settings.artist ?? ''),
                            cover:
                              typeof sticker.settings.cover === 'string'
                                ? sticker.settings.cover
                                : null,
                          }}
                          muted={isMuted}
                          onToggleSound={toggleSound}
                        />
                      </PlacedSticker>
                    ) : sticker.kind === 'LINK' && sticker.settings.url ? (
                      <PlacedSticker
                        key={sticker.id}
                        placement={placementOfSticker(sticker)}
                        onPointerDown={press.onSticker}
                        fitContent
                      >
                        <LinkSticker
                          link={sticker.settings as unknown as StoryLink}
                          onOpen={() =>
                            setLeaving(sticker.settings as unknown as StoryLink)
                          }
                        />
                      </PlacedSticker>
                    ) : sticker.kind === 'HASHTAG' ? (
                      <PlacedSticker
                        key={sticker.id}
                        placement={placementOfSticker(sticker)}
                        onPointerDown={press.onSticker}
                        fitContent
                      >
                        <HashtagSticker
                          tag={String(sticker.settings.tag ?? '')}
                        />
                      </PlacedSticker>
                    ) : sticker.kind === 'MENTION' &&
                      sticker.settings.username ? (
                      <PlacedSticker
                        key={sticker.id}
                        placement={placementOfSticker(sticker)}
                        onPointerDown={press.onSticker}
                        fitContent
                      >
                        <MentionSticker
                          username={String(sticker.settings.username)}
                        />
                      </PlacedSticker>
                    ) : sticker.kind === 'LOCATION' && sticker.settings.name ? (
                      <PlacedSticker
                        key={sticker.id}
                        placement={placementOfSticker(sticker)}
                        onPointerDown={press.onSticker}
                        fitContent
                      >
                        <LocationSticker
                          placeId={String(sticker.settings.placeId ?? '')}
                          name={String(sticker.settings.name)}
                        />
                      </PlacedSticker>
                    ) : sticker.kind === 'POST' ? (
                      <PlacedSticker
                        key={sticker.id}
                        placement={placementOfSticker(sticker)}
                        onPointerDown={press.onSticker}
                        fitContent
                      >
                        <SharedPostSticker
                          card={
                            (sticker.settings.post as SharedPostCard | null) ??
                            null
                          }
                        />
                      </PlacedSticker>
                    ) : sticker.kind === 'QUESTION' && !isOwner ? (
                      <PlacedSticker
                        key={sticker.id}
                        placement={placementOfSticker(sticker)}
                        onPointerDown={press.onSticker}
                      >
                        <QnaWidget
                          stickerId={sticker.id}
                          prompt={String(sticker.settings.prompt ?? '')}
                        />
                      </PlacedSticker>
                    ) : null,
                  )
                : // A story from a server without stickers.
                  [
                    currentStory.poll?.id ? (
                      <PlacedSticker
                        key="poll"
                        placement={placementOf(currentStory.poll)}
                        onPointerDown={press.onSticker}
                      >
                        <PollWidget pollId={currentStory.poll.id} />
                      </PlacedSticker>
                    ) : null,
                    currentStory.qnaBox?.id && !isOwner ? (
                      <PlacedSticker
                        key="qna"
                        placement={placementOf(currentStory.qnaBox)}
                        onPointerDown={press.onSticker}
                      >
                        <QnaWidget qnaBoxId={currentStory.qnaBox.id} />
                      </PlacedSticker>
                    ) : null,
                  ]}

              {/* Progress Bars */}
              <div
                data-testid="story-progress"
                className="absolute top-0 left-0 right-0 z-40 flex gap-1 p-3"
              >
                {stories.slice(person.start, person.end).map((story, i) => (
                  <div
                    key={story.id}
                    className="h-0.5 flex-1 bg-white/20 rounded-full overflow-hidden backdrop-blur-sm"
                  >
                    <div
                      className="h-full bg-white transition-all duration-100 ease-linear shadow-[0_0_10px_rgba(255,255,255,0.8)]"
                      style={{
                        width:
                          person.start + i < currentIndex
                            ? '100%'
                            : person.start + i === currentIndex
                              ? `${progress}%`
                              : '0%',
                      }}
                    />
                  </div>
                ))}
              </div>

              {/* Header */}
              <div className="absolute top-6 left-0 right-0 z-40 px-4 flex items-center justify-between gap-3 pointer-events-none">
                {isPaid ? (
                  <StoryPaidHeader
                    story={currentStory}
                    onOpenPanel={setPaidPanel}
                  />
                ) : (
                  <div className="flex items-center gap-3 pointer-events-auto">
                    <div className="ring-1 ring-white/20 rounded-full shadow-lg">
                      <UserAvatar
                        src={currentStory.profile?.avatar}
                        thumbnailUrl={currentStory.profile?.thumbnailUrl}
                        standardUrl={currentStory.profile?.standardUrl}
                        alt={currentStory.profile?.username || 'User'}
                        size="compact"
                      />
                    </div>
                    <div className="flex flex-col gap-0.5 justify-center">
                      <span className="text-white font-semibold text-[15px] leading-tight drop-shadow-lg flex items-center gap-1">
                        {currentStory.profile?.username}
                        <VerificationBadge
                          level={
                            currentStory.profile
                              ?.verificationLevel as VerificationLevel
                          }
                          size={14}
                        />
                      </span>
                      <span className="text-white/80 text-[13px] font-medium leading-tight drop-shadow-lg">
                        {getRelativeTime(currentStory.createdAt)}
                      </span>
                    </div>
                  </div>
                )}
                <div className="flex shrink-0 items-center gap-2.5 pointer-events-auto">
                  {isPaid && (
                    <StoryPaidMenuButton onOpen={() => setPaidPanel('menu')} />
                  )}
                  <button
                    type="button"
                    onClick={toggleSound}
                    aria-label={isMuted ? t('common.unmute') : t('common.mute')}
                    className="text-white/80 bg-black/30 hover:bg-black/50 w-11 h-11 flex items-center justify-center rounded-full backdrop-blur-md transition-colors shadow-lg"
                  >
                    {isMuted ? <VolumeX size={20} /> : <Volume2 size={20} />}
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label={t('story.close_viewer')}
                    className="text-white/80 bg-black/30 hover:bg-black/50 w-11 h-11 flex items-center justify-center rounded-full backdrop-blur-md transition-colors shadow-lg"
                  >
                    <X size={22} />
                  </button>
                </div>
              </div>

              {/* The tap and the long press */}
              <div
                className="absolute inset-0 z-30 select-none"
                data-testid="story-touch"
                onPointerDown={press.onStory}
              />
            </div>

            {/* On a phone, in the middle of what the story leaves under it,
                or over its bottom when that is too little. On a computer,
                over the bottom of the story. */}
            <div
              data-testid="story-footer"
              className={`absolute bottom-0 z-40 flex items-center px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] pointer-events-none ${STORY_WIDTH} ${FOOTER_HEIGHT} md:min-h-0 md:w-full md:pb-6`}
            >
              <div className="relative pointer-events-auto w-full">
                {canAddToStory ? (
                  <div className="mb-3 flex justify-center">
                    <Button
                      variant="glass"
                      type="button"
                      onClick={handleAddToStory}
                    >
                      <PlusCircle size={18} aria-hidden />
                      {t('story.add_to_your_story')}
                    </Button>
                  </div>
                ) : null}
                {adPost?.ad ? (
                  <StoryAdFooter
                    post={adPost}
                    ad={adPost.ad}
                    onOpen={recordAdOpened}
                  />
                ) : !isOwner ? (
                  <div className="flex items-center gap-3">
                    <form
                      onSubmit={handleSendReply}
                      className={`flex-1 min-w-0 bg-black/40 backdrop-blur-2xl border border-white/20 rounded-full min-h-12 pl-4 flex items-center shadow-2xl transition-all focus-within:bg-black/60 ${messageSent ? 'border-green-500/50 bg-green-500/20' : ''}`}
                    >
                      <input
                        type="text"
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        placeholder={
                          messageSent
                            ? t('story.sent')
                            : t('story.reply_placeholder')
                        }
                        className="bg-transparent text-white placeholder:text-white/50 flex-1 min-w-0 min-h-12 outline-none text-base font-medium"
                      />
                      <button
                        type="submit"
                        aria-label={t('story.send_reply')}
                        disabled={!replyText.trim() || isSendingReply}
                        className="w-11 h-11 mr-0.5 flex shrink-0 items-center justify-center text-white/80 disabled:opacity-30"
                      >
                        {messageSent ? (
                          <Check size={18} className="text-green-400" />
                        ) : (
                          <Send size={18} />
                        )}
                      </button>
                    </form>
                    <button
                      type="button"
                      onClick={handleLike}
                      aria-label={t('story.like')}
                      className="text-white bg-white/10 backdrop-blur-xl p-3 rounded-full border border-white/10"
                    >
                      <Heart
                        size={20}
                        className={
                          reactions.some(
                            (r) =>
                              r.profileId === profile?.id && r.reaction === '❤️',
                          )
                            ? 'fill-red-500 text-red-500'
                            : ''
                        }
                      />
                    </button>

                    <AnimatePresence>
                      {particles.map((p) => (
                        <motion.div
                          key={p.id}
                          initial={{ opacity: 0, y: 0, x: p.x, scale: 0.5 }}
                          animate={{
                            opacity: [0, 1, 1, 0],
                            y: -400 - p.y * 5,
                            x: p.x + (Math.random() * 40 - 20),
                            scale: [0.5, 1.5, 1, 1],
                          }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 1.5, ease: 'easeOut' }}
                          className="absolute bottom-14 right-6 text-xl pointer-events-none drop-shadow-lg z-50"
                        >
                          {p.emoji}
                        </motion.div>
                      ))}
                    </AnimatePresence>
                  </div>
                ) : (
                  // What does not fit beside the views takes a second line.
                  <div className="flex flex-wrap items-center gap-3">
                    <Button
                      variant="glass"
                      type="button"
                      onClick={handleShowViewers}
                    >
                      <Eye size={20} />
                      <span className="font-bold text-sm">
                        {currentStory._count?.views ?? viewers.length}{' '}
                        {t('story.views')}
                      </span>
                      {resultStickers.length > 0 ? (
                        <span className="text-xs font-semibold text-white/80 border-l border-white/20 pl-2">
                          {t('story.responses_tab')}
                        </span>
                      ) : null}
                    </Button>
                    <div className="ml-auto flex items-center gap-3">
                      {canPromote && (
                        <Button
                          variant="glass"
                          type="button"
                          onClick={() => setShowPromote(true)}
                        >
                          {t('story.promote')}
                        </Button>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setShowDeleteConfirm(true);
                        }}
                        aria-label={t('story.delete_this')}
                        className="text-white bg-black/40 backdrop-blur-xl p-3 rounded-full border border-white/20 hover:bg-red-500/80 hover:border-red-500 transition-all shadow-2xl"
                      >
                        <Trash2 size={20} />
                      </button>
                    </div>
                  </div>
                )}
                {isOwner && reactions.length > 0 && (
                  <div className="absolute inset-x-0 bottom-full mb-2 flex flex-wrap gap-2 pointer-events-none">
                    {reactions.slice(0, 5).map((r) => (
                      <div
                        key={r.profileId}
                        className="flex items-center gap-1 bg-black/60 backdrop-blur-md rounded-full px-3 py-1.5 border border-white/20"
                      >
                        <span className="text-base">{r.reaction}</span>
                        <span className="text-xs font-medium text-white">
                          {r.profile?.username}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        </AnimatePresence>
      </div>
      {isPaid && (
        <StoryPaidPanels
          story={currentStory}
          panel={paidPanel}
          onChange={setPaidPanel}
          onHidden={(payer) => {
            hiddenPayers.current.add(payer);
            handleNext();
          }}
        />
      )}
      {showDeleteConfirm && (
        <StoryDeleteConfirm
          onConfirm={confirmDelete}
          onCancel={(e) => {
            e?.stopPropagation();
            setShowDeleteConfirm(false);
          }}
        />
      )}
      {showPromote && (
        <Suspense fallback={null}>
          <PromoteModal
            story={{
              id: currentStory.id,
              thumbnail:
                currentStory.thumbnailUrl ||
                (currentStory.mediaType === 'video'
                  ? currentStory.url
                  : currentStory.standardUrl || currentStory.url),
              isVideo:
                currentStory.mediaType === 'video' &&
                !currentStory.thumbnailUrl,
              expiresAt: currentStory.expiresAt,
            }}
            onClose={() => setShowPromote(false)}
            onToast={(msg, type) => {
              if (type === 'success') toast.success(msg);
              else toast.error(msg);
            }}
          />
        </Suspense>
      )}
      {leaving && currentStory ? (
        <LinkLeaveSheet
          link={leaving}
          storyId={currentStory.id}
          onOpened={recordPromotionOpened}
          onClose={() => setLeaving(null)}
        />
      ) : null}
      {showViewers && (
        <StoryViewersSheet
          viewers={viewers}
          isLoading={isLoadingViewers}
          stickers={resultStickers}
          onClose={(e) => {
            e?.stopPropagation();
            setShowViewers(false);
          }}
        />
      )}
    </div>
  );

  return createPortal(modalContent, document.body);
}
