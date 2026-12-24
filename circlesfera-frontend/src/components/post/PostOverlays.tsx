import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence } from 'framer-motion';
import { lazy, Suspense, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  canHaveCollaborator,
  useCollaboration,
} from '../../hooks/useCollaboration';
import { useHideAdvertiser } from '../../hooks/useHideAdvertiser';
import { usePostInteractionSettings } from '../../hooks/usePostInteractionSettings';
import type { UsePostInteractionsReturn } from '../../hooks/usePostInteractions';
import { useProfilePin } from '../../hooks/useProfilePin';
import { api, archiveApi } from '../../services';
import type { Post } from '../../types';
import { canOfferStoryShare, postStoryCard } from '../../utils/storyShare';
import AddToCollectionModal from '../modals/AddToCollectionModal';
import MuteDurationModal from '../modals/MuteDurationModal';
import ReportModal from '../modals/ReportModal';
import SharePostModal from '../modals/SharePostModal';
import { buildPostElement } from '../story/storyComposer.append';
import { storyStartRoute } from '../story/storyStart';
import CollaboratorDialog from './CollaboratorDialog';
import PostMenu from './PostMenu';
import PostModals from './PostModals';
import WhyAdDialog from './WhyAdDialog';
import WhySeeingDialog from './WhySeeingDialog';

const PromoteModal = lazy(() => import('../creator/PromoteModal'));

interface PostOverlaysProps {
  post: Post;
  interactions: UsePostInteractionsReturn;
}

export default function PostOverlays({
  post,
  interactions,
}: PostOverlaysProps) {
  const { t } = useTranslation();
  const {
    menuRef,
    isOwner,
    canPromote,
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
    handleMute,
    collectionId,
  } = interactions;

  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [whyOpen, setWhyOpen] = useState(false);
  const [collaboratorOpen, setCollaboratorOpen] = useState(false);
  const collaboration = useCollaboration(post);

  // Archiving takes the post off the profile and every list, for everyone,
  // the author included; showing it again puts it back in its place.
  const isArchived = Boolean(post.archivedAt);
  const archiveMutation = useMutation({
    mutationFn: () =>
      isArchived ? archiveApi.unarchive(post.id) : archiveApi.archive(post.id),
    onSuccess: () => {
      toast.success(
        isArchived
          ? t('settings.archive.shown')
          : t('settings.archive.archived'),
      );
      for (const queryKey of [
        ['feed'],
        ['posts'],
        ['userPosts'],
        ['frames'],
        ['userFrames'],
        ['profile'],
        ['archive'],
        ['post', post.id],
      ]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
    onError: () => {
      toast.error(
        isArchived
          ? t('settings.archive.show_error')
          : t('settings.archive.archive_error'),
      );
    },
  });

  // Of an ad or a promoted post, what is hidden is what its author pays for.
  const isPaid = Boolean(post.isPromoted);
  const { hideAdvertiser } = useHideAdvertiser();

  const interactionSettings = usePostInteractionSettings(post);
  const profilePin = useProfilePin(post);

  const hidePost = async () => {
    setShowMenu(false);
    try {
      await api.post(`/feed/preferences/hide-post/${post.id}`);
      toast.success(t('feedPrefs.post_hidden'));
      queryClient.invalidateQueries({ queryKey: ['feed'] });
      queryClient.invalidateQueries({ queryKey: ['forYou'] });
    } catch {
      toast.error(t('feedPrefs.post_hide_error'));
    }
  };

  const hideAuthor = async () => {
    setShowMenu(false);
    const authorId = post.profileId || post.profile?.id;
    if (!authorId) return;
    try {
      await api.post(`/feed/preferences/hide-author/${authorId}`);
      toast.success(t('feedPrefs.author_hidden'));
      queryClient.invalidateQueries({ queryKey: ['feed'] });
      queryClient.invalidateQueries({ queryKey: ['forYou'] });
    } catch {
      toast.error(t('feedPrefs.author_hide_error'));
    }
  };

  return (
    <>
      <AnimatePresence>
        {showMenu && (
          <PostMenu
            showMenu={showMenu}
            menuRef={menuRef}
            menuPosition={menuPosition}
            isOwner={isOwner}
            onClose={() => setShowMenu(false)}
            onEdit={() => {
              setShowMenu(false);
              setEditCaption(post.caption || '');
              setShowEditModal(true);
            }}
            onDelete={() => {
              setShowMenu(false);
              setShowDeleteModal(true);
            }}
            onReport={() => {
              setShowMenu(false);
              setShowReportModal(true);
            }}
            onPromote={
              canPromote
                ? () => {
                    setShowMenu(false);
                    setShowPromoteModal(true);
                  }
                : undefined
            }
            onArchive={
              isOwner
                ? () => {
                    setShowMenu(false);
                    archiveMutation.mutate();
                  }
                : undefined
            }
            isArchived={isArchived}
            onTogglePin={
              (isOwner || collaboration.isCollaborator) && !isArchived
                ? () => {
                    setShowMenu(false);
                    profilePin.togglePin();
                  }
                : undefined
            }
            pinned={profilePin.pinned}
            onToggleComments={
              isOwner
                ? () => {
                    setShowMenu(false);
                    interactionSettings.toggleComments();
                  }
                : undefined
            }
            commentsOff={interactionSettings.commentsOff}
            onToggleLikes={
              isOwner
                ? () => {
                    setShowMenu(false);
                    interactionSettings.toggleLikes();
                  }
                : undefined
            }
            likesHidden={interactionSettings.likesHidden}
            onCollaborator={
              isOwner && canHaveCollaborator(post)
                ? () => {
                    setShowMenu(false);
                    setCollaboratorOpen(true);
                  }
                : undefined
            }
            onLeaveCollaboration={
              collaboration.isCollaborator
                ? () => {
                    setShowMenu(false);
                    collaboration.leave();
                  }
                : undefined
            }
            onAddToCollection={() => {
              setShowMenu(false);
              setShowAddToCollectionModal(true);
            }}
            onWhy={
              !isOwner
                ? () => {
                    setShowMenu(false);
                    setWhyOpen(true);
                  }
                : undefined
            }
            onMute={!isOwner ? handleMute : undefined}
            onHidePost={!isOwner ? hidePost : undefined}
            onHideAuthor={!isOwner && !isPaid ? hideAuthor : undefined}
            onHideAdvertiser={
              !isOwner && isPaid
                ? () => {
                    setShowMenu(false);
                    hideAdvertiser({
                      profileId: post.profileId,
                      username: post.profile.username,
                    });
                  }
                : undefined
            }
            advertiser={post.profile?.username}
            onAddToStory={
              canOfferStoryShare(post)
                ? () => {
                    setShowMenu(false);
                    const route = storyStartRoute({
                      elements: [buildPostElement(postStoryCard(post))],
                    });
                    navigate(route.to, route.options);
                  }
                : undefined
            }
          />
        )}
      </AnimatePresence>

      <PostModals
        showDeleteModal={showDeleteModal}
        setShowDeleteModal={setShowDeleteModal}
        onDelete={() => deleteMutation.mutate()}
        isDeleting={deleteMutation.isPending}
        showEditModal={showEditModal}
        setShowEditModal={setShowEditModal}
        editCaption={editCaption}
        setEditCaption={setEditCaption}
        onEdit={handleEdit}
        isEditing={updateMutation.isPending}
      />

      {collaboratorOpen && (
        <CollaboratorDialog
          postId={post.id}
          isOpen={collaboratorOpen}
          onClose={() => setCollaboratorOpen(false)}
        />
      )}

      {post.ad && (
        <WhyAdDialog
          ad={post.ad}
          isOpen={whyOpen}
          onClose={() => setWhyOpen(false)}
        />
      )}
      {whyOpen && !post.ad && (
        <WhySeeingDialog
          postId={post.id}
          isOpen={whyOpen}
          onClose={() => setWhyOpen(false)}
        />
      )}

      <ReportModal
        isOpen={showReportModal}
        onClose={() => setShowReportModal(false)}
        targetType="POST"
        targetId={post.id}
      />

      <AnimatePresence>
        {showShareModal && (
          <SharePostModal
            isOpen={showShareModal}
            onClose={() => setShowShareModal(false)}
            post={post}
          />
        )}
      </AnimatePresence>

      {showMuteModal && post.profile?.username ? (
        <MuteDurationModal
          isOpen={showMuteModal}
          username={post.profile.username}
          onClose={() => setShowMuteModal(false)}
        />
      ) : null}

      {showAddToCollectionModal && (
        <AddToCollectionModal
          isOpen={showAddToCollectionModal}
          onClose={() => setShowAddToCollectionModal(false)}
          postId={post.id}
          currentCollectionId={collectionId}
        />
      )}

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
    </>
  );
}
