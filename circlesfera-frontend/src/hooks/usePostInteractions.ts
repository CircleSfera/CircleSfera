import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { bookmarksApi, creatorApi, placementsApi, postsApi } from '../services';
import { useAuthStore } from '../stores/authStore';
import type { Post } from '../types';
import { telemetry } from '../utils/telemetry';
import { useAdSeen } from './useAdSeen';
import { usePromotionsOnSale } from './usePromotionsOnSale';

// Tells the server something of a promotion or an ad once a day, as it counts it. One
// that did not reach the server is told again the next time.
function tellOnceADay(
  told: RefObject<string | null>,
  id: string,
  tell: (id: string) => Promise<unknown>,
) {
  const mark = `${id} ${new Date().toISOString().slice(0, 10)}`;
  if (told.current === mark) return;
  told.current = mark;
  tell(id).catch((error) => {
    if (told.current === mark) told.current = null;
    console.error(error);
  });
}

export function usePostInteractions(post: Post) {
  const queryClient = useQueryClient();
  const profile = useAuthStore((state) => state.profile);
  // Promoting follows the kind of account, not a paid plan; it is offered
  // on the web only, while promotions are on sale.
  const canPromote = usePromotionsOnSale();
  const isOwner = profile?.id === post.profileId;

  const [showMenu, setShowMenu] = useState(false);
  const [menuPosition, setMenuPosition] = useState({ top: 0, right: 0 });
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showReportModal, setShowReportModal] = useState(false);
  const [showAddToCollectionModal, setShowAddToCollectionModal] =
    useState(false);
  const [showPromoteModal, setShowPromoteModal] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showMuteModal, setShowMuteModal] = useState(false);
  const [editCaption, setEditCaption] = useState(post.caption || '');
  const [likesCount, setLikesCount] = useState(post._count?.likes || 0);
  // The count follows the server's whenever it changes: a like count the
  // author hid or showed again arrives with the post.
  const serverLikes = post._count?.likes ?? 0;
  useEffect(() => {
    setLikesCount(serverLikes);
  }, [serverLikes]);
  const [isDeleted, setIsDeleted] = useState(false);

  const postRef = useRef<HTMLDivElement>(null);
  // The promotion or ad, and the day, whose view, and whose click, was told: another one
  // shown in the same place is told anew.
  const viewRecorded = useRef<string | null>(null);
  const clickRecorded = useRef<string | null>(null);
  // Told as the person opens a promoted post, its author or a link of it; the
  // server counts one a day.
  const recordOpened = () => {
    if (post.ad) {
      tellOnceADay(clickRecorded, post.ad.id, placementsApi.opened);
      return;
    }
    if (!post.isPromoted || !post.promotionId) return;
    tellOnceADay(
      clickRecorded,
      post.promotionId,
      creatorApi.recordPromotionClick,
    );
  };
  const recordAdSeen = useCallback((adId: string) => {
    tellOnceADay(viewRecorded, adId, placementsApi.seen);
  }, []);
  useAdSeen(postRef, post.ad?.id, recordAdSeen);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let visibleStartTime = 0;
    const observer = new IntersectionObserver(
      (entries) => {
        const [entry] = entries;
        if (entry.isIntersecting) {
          visibleStartTime = Date.now();
          telemetry.track({
            eventType: 'IMPRESSION',
            targetId: post.id,
            targetType: 'POST',
          });

          if (post.isPromoted && post.promotionId) {
            tellOnceADay(
              viewRecorded,
              post.promotionId,
              creatorApi.recordPromotionView,
            );
          }
        } else if (visibleStartTime > 0) {
          const duration = Date.now() - visibleStartTime;
          if (duration > 500) {
            telemetry.track({
              eventType: 'DWELL_TIME',
              targetId: post.id,
              targetType: 'POST',
              dwellTime: duration,
            });
          }
          visibleStartTime = 0;
        }
      },
      { threshold: 0.3 },
    );

    if (postRef.current) {
      observer.observe(postRef.current);
    }

    return () => {
      observer.disconnect();
      if (visibleStartTime > 0) {
        const duration = Date.now() - visibleStartTime;
        if (duration > 500) {
          telemetry.track({
            eventType: 'DWELL_TIME',
            targetId: post.id,
            targetType: 'POST',
            dwellTime: duration,
          });
        }
      }
    };
  }, [post.id, post.isPromoted, post.promotionId]);

  const { data: bookmarkData } = useQuery({
    queryKey: ['bookmark', post.id],
    queryFn: () => bookmarksApi.check(post.id),
  });
  const isBookmarked = bookmarkData?.data?.bookmarked ?? false;
  const collectionId = (
    bookmarkData?.data as { bookmarked?: boolean; collectionId?: string }
  )?.collectionId;

  const toggleBookmarkMutation = useMutation({
    mutationFn: (id: string) => bookmarksApi.toggle(id),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: ['bookmark', post.id] });
      const previousBookmark = queryClient.getQueryData(['bookmark', post.id]);

      const newBookmarked = !isBookmarked;
      queryClient.setQueryData(['bookmark', post.id], {
        data: { bookmarked: newBookmarked },
      });

      if (newBookmarked) {
        telemetry.track({
          eventType: 'SAVE',
          targetId: post.id,
          targetType: 'POST',
        });
      }

      return { previousBookmark };
    },
    onError: (err, variables, context) => {
      console.error('Failed to toggle bookmark:', err, 'for post:', variables);
      if (context?.previousBookmark) {
        queryClient.setQueryData(
          ['bookmark', post.id],
          context.previousBookmark,
        );
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['bookmark', post.id] });
      queryClient.invalidateQueries({ queryKey: ['bookmarks'] });
    },
  });

  useEffect(() => {
    if (showMenu && menuButtonRef.current) {
      const rect = menuButtonRef.current.getBoundingClientRect();
      setMenuPosition({
        top: rect.bottom + 8,
        right: window.innerWidth - rect.right,
      });
    }
  }, [showMenu]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        menuRef.current &&
        !menuRef.current.contains(event.target as Node) &&
        menuButtonRef.current &&
        !menuButtonRef.current.contains(event.target as Node)
      ) {
        setShowMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const deleteMutation = useMutation({
    mutationFn: () => postsApi.delete(post.id),
    onSuccess: () => {
      setShowDeleteModal(false);
      setIsDeleted(true);
      queryClient.invalidateQueries({ queryKey: ['feed'] });
      queryClient.invalidateQueries({ queryKey: ['posts'] });
      queryClient.invalidateQueries({ queryKey: ['userPosts'] });
      queryClient.invalidateQueries({ queryKey: ['frames'] });
      queryClient.invalidateQueries({ queryKey: ['userFrames'] });
      queryClient.invalidateQueries({ queryKey: ['userTagged'] });
      // Its profile counts one post less.
      queryClient.invalidateQueries({ queryKey: ['profile'] });
    },
  });

  const updateMutation = useMutation({
    mutationFn: (caption: string) => postsApi.update(post.id, caption),
    onSuccess: () => {
      setShowEditModal(false);
      queryClient.invalidateQueries({ queryKey: ['feed'] });
      queryClient.invalidateQueries({ queryKey: ['posts'] });
      queryClient.invalidateQueries({ queryKey: ['post', post.id] });
    },
  });

  const handleEdit = (e: React.FormEvent) => {
    e.preventDefault();
    updateMutation.mutate(editCaption);
  };

  const handleToggleBookmark = () => {
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate(50);
    }
    toggleBookmarkMutation.mutate(post.id);
  };

  const handleLikeToggle = (newLiked: boolean) => {
    setLikesCount((prev) => (newLiked ? prev + 1 : prev - 1));
    if (newLiked) {
      telemetry.track({
        eventType: 'LIKE',
        targetId: post.id,
        targetType: 'POST',
      });
    }
  };

  const handleShare = () => {
    setShowShareModal(true);
    telemetry.track({
      eventType: 'SHARE',
      targetId: post.id,
      targetType: 'POST',
    });
  };

  const handleMute = () => {
    setShowMenu(false);
    setShowMuteModal(true);
  };

  return {
    postRef,
    menuButtonRef,
    menuRef,
    isOwner,
    canPromote,
    isDeleted,
    likesCount,
    isBookmarked,
    collectionId,
    isBookmarkPending: toggleBookmarkMutation.isPending,
    showMenu,
    setShowMenu,
    menuPosition,
    showDeleteModal,
    setShowDeleteModal,
    showEditModal,
    setShowEditModal,
    showReportModal,
    setShowReportModal,
    showAddToCollectionModal,
    setShowAddToCollectionModal,
    showPromoteModal,
    setShowPromoteModal,
    showShareModal,
    setShowShareModal,
    showMuteModal,
    setShowMuteModal,
    editCaption,
    setEditCaption,
    deleteMutation,
    updateMutation,
    handleEdit,
    handleToggleBookmark,
    handleLikeToggle,
    handleShare,
    handleMute,
    recordOpened,
  };
}

export type UsePostInteractionsReturn = ReturnType<typeof usePostInteractions>;
