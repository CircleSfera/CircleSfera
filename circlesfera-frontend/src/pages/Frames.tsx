import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { EmptyState, ErrorState } from '../components/ErrorEmptyStates';
import FrameItem from '../components/FrameItem';
import FrameOptionsSheet, {
  type FrameMenuActions,
} from '../components/frames/FrameOptionsSheet';
import { LoadingSpinner } from '../components/LoadingStates';
import AddToCollectionModal from '../components/modals/AddToCollectionModal';
import FrameCommentsModal from '../components/modals/FrameCommentsModal';
import SharePostModal from '../components/modals/SharePostModal';
import CollaboratorDialog from '../components/post/CollaboratorDialog';
import {
  canHaveCollaborator,
  useCollaboration,
} from '../hooks/useCollaboration';
import { learnFollows } from '../hooks/useFrameFollow';
import { usePostInteractionSettings } from '../hooks/usePostInteractionSettings';
import { useProfilePin } from '../hooks/useProfilePin';
import { postsApi } from '../services';
import { useAuthStore } from '../stores/authStore';
import type { PaginatedResponse, Post } from '../types';
import { isCachedAnswer } from '../utils/cachedAnswer';
import { hasCreatorTools } from '../utils/creatorTools';
import { queryKeys } from '../utils/queryKeys';

export default function Frames() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const targetPostId = searchParams.get('post');
  const scrolledToTarget = useRef(false);
  const [activeFrameIndex, setActiveFrameIndex] = useState(0);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [collaboratorOpen, setCollaboratorOpen] = useState(false);
  const [menuActions, setMenuActions] = useState<FrameMenuActions | null>(null);
  const profile = useAuthStore((state) => state.profile);
  const queryClient = useQueryClient();
  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);

  const {
    data,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading,
    isError,
    refetch,
  } = useInfiniteQuery<PaginatedResponse<Post>>({
    queryKey: queryKeys.frames(),
    queryFn: async ({ pageParam }) => {
      const askedAt = Date.now();
      const res = await postsApi.getFrames(pageParam as number, 10);
      if (!isCachedAnswer(res)) {
        learnFollows(queryClient, res.data.data, askedAt);
      }
      return res.data;
    },
    getNextPageParam: (lastPage) => {
      if (lastPage.meta.page < lastPage.meta.totalPages) {
        return lastPage.meta.page + 1;
      }
      return undefined;
    },
    initialPageParam: 1,
  });

  const { data: targetPostResponse } = useQuery({
    queryKey: queryKeys.post(targetPostId ?? undefined),
    queryFn: async () => {
      const askedAt = Date.now();
      const res = await postsApi.getById(targetPostId!);
      if (!isCachedAnswer(res)) {
        learnFollows(queryClient, [res.data], askedAt);
      }
      return res;
    },
    enabled: !!targetPostId,
  });

  const frames = data?.pages.flatMap((page) => page.data) || [];

  const displayFrames = useMemo(() => {
    const target = targetPostResponse?.data;
    if (target?.type !== 'FRAME') return frames;
    if (frames.some((frame) => frame.id === target.id && !frame.ad)) {
      return frames;
    }
    return [target, ...frames];
  }, [frames, targetPostResponse]);

  useEffect(() => {
    scrolledToTarget.current = false;
    void targetPostId;
  }, [targetPostId]);

  useEffect(() => {
    if (
      !targetPostId ||
      scrolledToTarget.current ||
      displayFrames.length === 0 ||
      isLoading
    ) {
      return;
    }

    const index = displayFrames.findIndex(
      (frame) => frame.id === targetPostId && !frame.ad,
    );
    if (index < 0) return;

    setActiveFrameIndex(index);
    scrolledToTarget.current = true;

    const frameId = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        itemRefs.current[index]?.scrollIntoView();
      });
    });

    return () => cancelAnimationFrame(frameId);
  }, [targetPostId, displayFrames, isLoading]);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const index = Number(entry.target.getAttribute('data-index'));
            setActiveFrameIndex((prev) => {
              if (prev !== index) {
                setCommentsOpen(false);
                setShareOpen(false);
                setSaveOpen(false);
                setMenuOpen(false);
              }
              return index;
            });

            if (
              index >= displayFrames.length - 3 &&
              hasNextPage &&
              !isFetchingNextPage
            ) {
              fetchNextPage();
            }
          }
        });
      },
      {
        root: containerRef.current,
        threshold: 0.5,
      },
    );

    itemRefs.current.forEach((ref) => {
      if (ref) observer.observe(ref);
    });

    return () => observer.disconnect();
  }, [displayFrames.length, hasNextPage, isFetchingNextPage, fetchNextPage]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement?.tagName === 'INPUT' ||
        document.activeElement?.tagName === 'TEXTAREA'
      ) {
        return;
      }

      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        const newIndex =
          e.key === 'ArrowDown'
            ? Math.min(activeFrameIndex + 1, displayFrames.length - 1)
            : Math.max(activeFrameIndex - 1, 0);

        itemRefs.current[newIndex]?.scrollIntoView({ behavior: 'smooth' });
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeFrameIndex, displayFrames.length]);

  useEffect(() => {
    return () => {
      containerRef.current?.querySelectorAll('video').forEach((video) => {
        video.pause();
      });
    };
  }, []);

  // The author turns the active Frame's comments or like count off or on.
  const frameInteractionSettings = usePostInteractionSettings(
    displayFrames[activeFrameIndex],
  );
  // Its author manages the collaborator; the collaborator can leave.
  const frameCollaboration = useCollaboration(displayFrames[activeFrameIndex]);
  // The author pins the active Frame to the top of their profile.
  const frameProfilePin = useProfilePin(displayFrames[activeFrameIndex]);

  if (isLoading) {
    return (
      <div className="h-full min-h-0 w-full flex items-center justify-center">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="h-full min-h-0 w-full flex items-center justify-center">
        <ErrorState
          title={t('frames.load_error_title')}
          message={t('frames.load_error_message')}
          onRetry={() => refetch()}
        />
      </div>
    );
  }

  if (frames.length === 0 && !targetPostId) {
    return (
      <div className="h-full min-h-0 w-full flex items-center justify-center">
        <EmptyState
          icon="posts"
          title={t('frames.no_frames')}
          message={t('frames.be_first')}
        />
      </div>
    );
  }

  if (displayFrames.length === 0) {
    return (
      <div className="h-full min-h-0 w-full flex items-center justify-center">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  const activeFrame = displayFrames[activeFrameIndex];
  const isFrameOwner = profile?.id === activeFrame?.profileId;
  // Promoting follows the kind of account, not a paid plan.
  const canPromoteFrame = hasCreatorTools(profile?.accountType) && isFrameOwner;
  const blurredBgImage =
    activeFrame?.media?.[0]?.thumbnailUrl || activeFrame?.media?.[0]?.url;

  // Desktop player height cap: 9:16 at 390px width, bounded by viewport
  const desktopStageClass =
    'md:max-h-[min(calc(100dvh-6rem),693px)] md:h-[min(calc(100dvh-6rem),693px)]';

  return (
    <div
      className="h-full min-h-0 w-full flex flex-col max-md:px-3 max-md:py-1 max-md:justify-center md:items-center md:justify-center relative overflow-hidden"
      data-content-shell="vertical"
    >
      <div className="hidden md:block absolute inset-0 z-0">
        {blurredBgImage && (
          <>
            <img
              src={blurredBgImage}
              alt=""
              className="w-full h-full object-cover opacity-40 blur-[80px] transition-all duration-700 ease-in-out scale-110"
            />
            <div className="absolute inset-0 bg-black/40" />
          </>
        )}
      </div>

      {/* On phones the frame keeps its own shape, 9:16: as wide as the
          screen when the height allows it, and otherwise as tall as the
          space left between the bars, never stretched. */}
      <div
        className={`flex min-h-0 max-md:mx-auto max-md:aspect-9/16 max-md:h-[min(100%,calc((100vw-1.5rem)*16/9))] max-md:max-w-full max-md:self-center md:w-full md:flex-none md:justify-center md:items-center md:py-4 ${desktopStageClass}`}
      >
        <div
          className={`flex h-full min-h-0 w-full max-md:flex-col md:flex-row md:items-stretch md:overflow-hidden md:shadow-2xl md:border md:border-white/10 md:rounded-[20px] ${
            commentsOpen ? 'md:w-auto' : 'md:w-97.5'
          }`}
        >
          <div
            className={`relative h-full min-h-0 w-full max-md:max-w-97.5 max-md:mx-auto md:w-97.5 md:shrink-0 ${
              commentsOpen ? 'md:rounded-l-[20px]' : 'md:rounded-[20px]'
            }`}
          >
            <div
              ref={containerRef}
              className={`h-full w-full overflow-y-scroll overscroll-y-none snap-y snap-mandatory scrollbar-hide bg-black max-md:rounded-[20px] max-md:border max-md:border-white/10 max-md:shadow-2xl md:rounded-[inherit] md:bg-black/20 md:backdrop-blur-3xl relative z-10 md:border-0 md:shadow-none ${
                commentsOpen ? 'md:rounded-r-none' : ''
              }`}
            >
              {displayFrames.map((frame, index) => {
                const isNear = Math.abs(activeFrameIndex - index) <= 2;
                const isNext = index === activeFrameIndex + 1;
                const isActive = index === activeFrameIndex;

                return (
                  <div
                    // A Frame may come again as an ad, and the same ad on
                    // another page.
                    key={frame.ad ? `${frame.ad.id}-${index}` : frame.id}
                    ref={(el) => {
                      itemRefs.current[index] = el;
                    }}
                    data-index={index}
                    className="h-full w-full snap-start snap-always relative bg-black max-md:rounded-[20px] md:bg-transparent flex flex-col justify-center overflow-hidden"
                  >
                    {isNear ? (
                      <FrameItem
                        post={frame}
                        isActive={isActive}
                        isNext={isNext}
                        isLinked={frame.id === targetPostId}
                        onCommentsOpen={() => {
                          setShareOpen(false);
                          setSaveOpen(false);
                          setMenuOpen(false);
                          setCommentsOpen(true);
                        }}
                        onShareOpen={() => {
                          setCommentsOpen(false);
                          setSaveOpen(false);
                          setMenuOpen(false);
                          setShareOpen(true);
                        }}
                        onSaveOpen={() => {
                          setCommentsOpen(false);
                          setShareOpen(false);
                          setMenuOpen(false);
                          setSaveOpen(true);
                        }}
                        onMenuOpen={() => {
                          setCommentsOpen(false);
                          setShareOpen(false);
                          setSaveOpen(false);
                          setMenuOpen(true);
                        }}
                        onRegisterMenuActions={
                          isActive ? setMenuActions : undefined
                        }
                      />
                    ) : (
                      <div className="w-full h-full bg-surface-raised/50 animate-pulse" />
                    )}
                  </div>
                );
              })}
              {isFetchingNextPage && (
                <div className="h-full w-full snap-start flex items-center justify-center bg-black md:bg-transparent">
                  <LoadingSpinner size="md" />
                </div>
              )}
            </div>

            {activeFrame && (
              <div className="absolute inset-0 z-50 pointer-events-none overflow-hidden rounded-[inherit]">
                {commentsOpen && (
                  <div className="md:hidden absolute inset-0">
                    <FrameCommentsModal
                      variant="drawer"
                      isOpen
                      postId={activeFrame.id}
                      authorId={
                        activeFrame.profileId || activeFrame.profile?.id
                      }
                      onClose={() => setCommentsOpen(false)}
                    />
                  </div>
                )}
                {shareOpen && (
                  <SharePostModal
                    presentation="frame"
                    isOpen
                    post={activeFrame}
                    onClose={() => setShareOpen(false)}
                  />
                )}
                {saveOpen && (
                  <AddToCollectionModal
                    presentation="frame"
                    isOpen
                    postId={activeFrame.id}
                    onClose={() => setSaveOpen(false)}
                  />
                )}
                {collaboratorOpen && (
                  <CollaboratorDialog
                    postId={activeFrame.id}
                    isOpen
                    onClose={() => setCollaboratorOpen(false)}
                  />
                )}
                {menuOpen && menuActions && (
                  <FrameOptionsSheet
                    presentation="frame"
                    isOpen
                    isOwner={isFrameOwner}
                    onClose={() => setMenuOpen(false)}
                    onEdit={menuActions.onEdit}
                    onDelete={menuActions.onDelete}
                    onReport={menuActions.onReport}
                    onSave={menuActions.onSave}
                    onArchive={menuActions.onArchive}
                    onTogglePin={
                      isFrameOwner || frameCollaboration.isCollaborator
                        ? frameProfilePin.togglePin
                        : undefined
                    }
                    pinned={frameProfilePin.pinned}
                    onAddToStory={menuActions.onAddToStory}
                    onWhy={menuActions.onWhy}
                    onHideAdvertiser={menuActions.onHideAdvertiser}
                    advertiser={menuActions.advertiser}
                    onToggleComments={
                      isFrameOwner
                        ? frameInteractionSettings.toggleComments
                        : undefined
                    }
                    commentsOff={frameInteractionSettings.commentsOff}
                    onToggleLikes={
                      isFrameOwner
                        ? frameInteractionSettings.toggleLikes
                        : undefined
                    }
                    likesHidden={frameInteractionSettings.likesHidden}
                    onToggleTemplate={
                      isFrameOwner ? menuActions.onToggleTemplate : undefined
                    }
                    templateOffered={menuActions.templateOffered}
                    onCollaborator={
                      isFrameOwner && canHaveCollaborator(activeFrame)
                        ? () => setCollaboratorOpen(true)
                        : undefined
                    }
                    onLeaveCollaboration={
                      frameCollaboration.isCollaborator
                        ? frameCollaboration.leave
                        : undefined
                    }
                    onPromote={
                      canPromoteFrame ? menuActions.onPromote : undefined
                    }
                  />
                )}
              </div>
            )}
          </div>

          {commentsOpen && activeFrame && (
            <div className="hidden md:flex md:w-90 md:shrink-0 md:min-h-0 md:h-full md:border-l md:border-white/10 relative z-10">
              <FrameCommentsModal
                variant="sidebar"
                isOpen
                postId={activeFrame.id}
                authorId={activeFrame.profileId || activeFrame.profile?.id}
                onClose={() => setCommentsOpen(false)}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
