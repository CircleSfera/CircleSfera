import type { PlaceInput, PostShape } from '@circlesfera/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { ShareStep } from '../components/create-post/ShareProgress';
import { buildPostElement } from '../components/story/storyComposer.append';
import { STORY_STICKER_MAX } from '../components/story/storyComposer.constants';
import type { StoryCanvasSize } from '../components/story/storyComposer.export';
import { stickersFromElements } from '../components/story/storyInteractive';
import { storyStartRoute } from '../components/story/storyStart';
import {
  FRAME_MAX_DURATION_SEC,
  FRAME_MIN_DURATION_SEC,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_MB,
} from '../constants/uploadLimits';
import { interactiveApi, postsApi, storiesApi } from '../services';
import { studioTemplatesApi } from '../services/studioTemplates.service';
import type { StudioTemplateHandoff } from '../stores/uiStore';
import type {
  Audio as AudioTrack,
  CreatePostDto,
  CreateStoryDto,
  Post,
  StoryElement,
} from '../types';
import { apiErrorBody, apiErrorCode } from '../utils/apiErrorMessage';
import { isFrameClipInRange } from '../utils/frameClip';
import { logger } from '../utils/logger';
import { canOfferStoryShare, postStoryCard } from '../utils/storyShare';
import { stepOffBackGuard } from './useBackGuard';
import type {
  CreateMode,
  InteractiveDraft,
  MediaFile,
  PostTagData,
  StoryOverlay,
} from './useCreatePostState';
import type { UploadResult } from './useMediaUpload';

/**
 * A Frame from the gallery, put together by the server as one clip: its
 * window, its painted layer, its look and its sound.
 */
async function frameFromServer(
  media: MediaFile,
  window: NonNullable<MediaFile['videoData']>,
  onStep: (step: ShareStep) => void,
): Promise<MediaFile> {
  const [{ assembleFrame }, { frameLookFromFilterText }] = await Promise.all([
    import('../components/create-post/frameAssembly'),
    import('../components/create-post/frameLook'),
  ]);
  const layer = media.overlayDataUrl
    ? await (await fetch(media.overlayDataUrl)).blob()
    : null;
  const startMs = Math.round(window.startTime * 1000);
  const endMs = Math.round(window.endTime * 1000);
  const frame = await assembleFrame(
    [{ file: media.file, startMs, endMs, ms: endMs }],
    {
      layer,
      look: frameLookFromFilterText(media.filter),
      muted: window.muted,
    },
    (step) =>
      onStep(
        step.kind === 'uploading' && step.sent !== undefined && step.sent < 1
          ? { kind: 'uploading', sent: step.sent }
          : { kind: 'preparing' },
      ),
  );
  return {
    ...media,
    file: frame.file,
    remoteUrl: frame.url,
    assembledFrame: true,
  };
}

interface MutationDeps {
  mode: CreateMode;
  /** Open one's story with a card of the post once it is published. */
  shareToStory?: boolean;
  /** The shape of a post; a Frame has none. */
  postShape: PostShape;
  caption: string;
  hideLikes: boolean;
  turnOffComments: boolean;
  coverTimeMs: number | null;
  /** An image chosen as a frame's cover, sent with it. */
  coverImage?: File | null;
  isSensitive: boolean;
  location: string;
  selectedPlace: PlaceInput | null;
  selectedAudio: AudioTrack | null;
  audioStartMs: number;
  /** A song already mixed into the video (from the Edits Studio). */
  songInVideo?: { id: string; startMs: number } | null;
  /** The Studio template of the video, and whether to offer it from the Frame. */
  studioTemplate?: StudioTemplateHandoff | null;
  offerTemplate?: boolean;
  isCloseFriendsOnly: boolean;
  scheduledAt: string;
  interactiveDraft: InteractiveDraft;
  storyElements: StoryElement[];
  /** The canvas the story elements were placed on, once composed. */
  storyCanvasSize: StoryCanvasSize | null;
  /** What is painted over a video story, with the video it belongs to. */
  storyOverlay?: StoryOverlay | null;
  mediaFiles: MediaFile[];
  altTextMap: Record<number, string>;
  tagsMap: Record<number, PostTagData[]>;
  isProcessingEdit: boolean;
  setIsProcessingEdit: (val: boolean) => void;
  uploadFiles: (
    files: MediaFile[],
    altTextMap: Record<number, string>,
    onProgress?: (sent: number) => void,
  ) => Promise<UploadResult[]>;
  setShowFrameTrim: (val: boolean) => void;
}

/** Why the server refused a link of a story, each with its own message. */
const LINK_REFUSALS: ReadonlySet<string> = new Set([
  'LINK_INVALID',
  'LINK_HTTPS_ONLY',
  'LINK_IP_NOT_ALLOWED',
  'LINK_HOST_NOT_ALLOWED',
  'LINK_DOMAIN_BLOCKED',
  'LINKS_PER_DAY_REACHED',
  'ONE_LINK_STICKER_PER_STORY',
]);

/** Why the server refused a post shared to a story, each with its message. */
const POST_SHARE_REFUSALS: ReadonlySet<string> = new Set([
  'SHARED_POST_NOT_FOUND',
  'POST_SHARING_TURNED_OFF',
]);

// A media edit (filter, crop, trim, overlay) that could not be applied.
class EditExportError extends Error {}

export function useCreatePostMutation(deps: MutationDeps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Where the sharing is, to show it; none while nothing is being shared.
  const [shareStep, setShareStep] = useState<ShareStep | null>(null);

  const createPostMutation = useMutation({
    mutationFn: async (data: CreatePostDto) => {
      const res = await postsApi.create(data);
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['posts'] });
      queryClient.invalidateQueries({ queryKey: ['feed'] });
      queryClient.invalidateQueries({ queryKey: ['frames'] });
    },
  });

  const createStoryMutation = useMutation({
    mutationFn: async (data: CreateStoryDto) => {
      return storiesApi.create(data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['stories'] });
      queryClient.invalidateQueries({ queryKey: ['my-stories'] });
    },
  });

  // The files already published as stories, when one of several failed: sent
  // again, only the others are, and those edited since.
  const published = useRef(new WeakMap<File, unknown[]>());

  const handleSubmit = async () => {
    if (deps.mediaFiles.length === 0) return;

    if (deps.caption.length > 2200) {
      toast.error(t('createPost.caption.too_long'));
      return;
    }

    if (
      deps.mode === 'STORY' &&
      stickersFromElements(deps.storyElements, deps.storyCanvasSize).length >
        STORY_STICKER_MAX
    ) {
      toast.error(
        t('createPost.storyComposer.stickers_limit', {
          max: STORY_STICKER_MAX,
        }),
      );
      return;
    }

    if (deps.mode === 'FRAME') {
      const clip = deps.mediaFiles[0];
      if (clip?.type !== 'video') {
        toast.error(t('createPost.upload.frame_video_only'));
        return;
      }
      const clipWindow = clip.videoData;
      if (!clipWindow || !isFrameClipInRange(clipWindow)) {
        toast.error(
          t('createPost.upload.frame_duration', {
            min: FRAME_MIN_DURATION_SEC,
            max: FRAME_MAX_DURATION_SEC,
          }),
        );
        deps.setShowFrameTrim(true);
        return;
      }
    }

    const oversized = deps.mediaFiles.filter(
      (m) => m.file.size > MAX_UPLOAD_BYTES,
    );
    if (oversized.length > 0) {
      toast.error(
        t('createPost.upload.file_too_large', {
          name: oversized[0].file.name,
          maxMb: MAX_UPLOAD_MB,
        }),
      );
      return;
    }

    try {
      deps.setIsProcessingEdit(true);
      setShareStep({ kind: 'preparing' });

      const processedFilesPromises = deps.mediaFiles.map(async (m) => {
        if (
          m.assembledFrame ||
          (!m.filter && !m.cropData && !m.overlayDataUrl && !m.videoData)
        ) {
          return m;
        }

        // A Frame is put together by the server, with its trim, what is
        // painted over it and its filter: the phone does not re-encode it.
        if (deps.mode === 'FRAME' && m.type === 'video' && m.videoData) {
          try {
            return await frameFromServer(m, m.videoData, setShareStep);
          } catch (e) {
            logger.error(
              'Error putting a Frame together, failing submission',
              e,
            );
            throw new EditExportError('frame assembly failed');
          }
        }

        try {
          let exportedFile: File;
          if (m.type === 'video') {
            const { exportEditedVideo } = await import('../utils/videoExport');
            exportedFile = await exportEditedVideo(
              m.file,
              m.filter || '',
              m.videoData,
              m.overlayDataUrl,
            );
          } else {
            const { exportEditedImage } = await import('../utils/imageExport');
            exportedFile = await exportEditedImage(
              m.file,
              m.filter || '',
              m.cropData,
              m.overlayDataUrl,
            );
          }
          return {
            ...m,
            file: exportedFile,
            // A copy uploaded before the edit (to write its description) is
            // not this file: the edited one is what gets uploaded.
            remoteUrl: undefined,
          };
        } catch (e) {
          logger.error('Error exporting file, failing submission', e);
          throw new EditExportError('edit export failed');
        }
      });

      const finalMediaFiles = await Promise.all(processedFilesPromises);
      const uploadedMedia = await deps.uploadFiles(
        finalMediaFiles,
        deps.altTextMap,
        // Sent whole, the server still has to take it in.
        (sent) =>
          setShareStep(
            sent < 1 ? { kind: 'uploading', sent } : { kind: 'publishing' },
          ),
      );
      setShareStep({ kind: 'publishing' });

      if (deps.mode === 'STORY') {
        // The stickers of a composed story go with it; it is one picture.
        const stickers = stickersFromElements(
          deps.storyElements,
          deps.storyCanvasSize,
        );
        // A video keeps its video: what is painted over it goes as a layer,
        // only with the very video it was painted on.
        const layer =
          deps.storyOverlay &&
          uploadedMedia[0]?.type === 'video' &&
          deps.storyOverlay.video === deps.mediaFiles[0]?.file
            ? deps.storyOverlay.layer
            : null;
        const overlayUrl = layer
          ? (
              await deps.uploadFiles(
                [{ file: layer, url: '', type: 'image' }],
                {},
              )
            )[0].url
          : undefined;
        const sent = await Promise.allSettled(
          deps.mediaFiles.map(async (media, idx) => {
            const { file } = media;
            // What is seen on it, which an edit changes without its file.
            const look = [
              JSON.stringify([
                media.filter,
                media.cropData,
                media.videoData,
                idx === 0 && stickers,
              ]),
              media.overlayDataUrl,
              idx === 0 && layer,
            ];
            const before = published.current.get(file);
            if (before && look.every((part, i) => part === before[i])) return;
            await createStoryMutation.mutateAsync({
              url: uploadedMedia[idx].url,
              standardUrl: uploadedMedia[idx].standardUrl,
              thumbnailUrl: uploadedMedia[idx].thumbnailUrl,
              mediaType: uploadedMedia[idx].type,
              isCloseFriendsOnly: deps.isCloseFriendsOnly,
              audioId: deps.selectedAudio?.id,
              audioStartMs: deps.selectedAudio ? deps.audioStartMs : 0,
              location: deps.location || undefined,
              place: deps.selectedPlace || undefined,
              scheduledAt: deps.scheduledAt
                ? new Date(deps.scheduledAt).toISOString()
                : undefined,
              ...(idx === 0 && stickers.length > 0 ? { stickers } : {}),
              ...(idx === 0 && overlayUrl ? { overlayUrl } : {}),
            });
            published.current.set(file, look);
          }),
        );
        const failed = sent.find((one) => one.status === 'rejected');
        if (failed) throw failed.reason;
        published.current = new WeakMap();
        // The editor it was made in is left for good, asking nothing.
        await stepOffBackGuard();
        navigate('/');
      } else {
        // An image chosen as a frame's cover is sent as any other upload.
        const coverImageUrl =
          deps.mode === 'FRAME' && deps.coverImage
            ? (
                await deps.uploadFiles(
                  [{ file: deps.coverImage, url: '', type: 'image' }],
                  {},
                )
              )[0].url
            : undefined;
        const payload: CreatePostDto = {
          caption: deps.caption,
          hideLikes: deps.hideLikes,
          turnOffComments: deps.turnOffComments,
          media: uploadedMedia,
          type: deps.mode,
          ...(deps.mode === 'POST' && { shape: deps.postShape }),
          // The cover of a frame, when its author chose one.
          ...(deps.mode === 'FRAME' &&
            deps.coverTimeMs !== null &&
            !coverImageUrl && { coverTimeMs: deps.coverTimeMs }),
          ...(coverImageUrl && { coverImageUrl }),
          // A song chosen here plays over the video; one already mixed into
          // it (from the Edits Studio) is sent so it counts as used, and the
          // video keeps its own sound.
          ...(deps.selectedAudio
            ? {
                audioId: deps.selectedAudio.id,
                audioStartMs: deps.audioStartMs,
              }
            : deps.songInVideo
              ? {
                  audioId: deps.songInVideo.id,
                  audioStartMs: deps.songInVideo.startMs,
                  audioInVideo: true,
                }
              : { audioId: undefined, audioStartMs: 0 }),
          location: deps.location || undefined,
          place: deps.selectedPlace || undefined,
          tags: Object.values(deps.tagsMap)
            .flat()
            .map((t) => ({
              profileId: t.profileId,
              x: t.x,
              y: t.y,
            })),
          contentRating: deps.isSensitive ? 'MATURE' : 'GENERAL',
          scheduledAt: deps.scheduledAt
            ? new Date(deps.scheduledAt).toISOString()
            : undefined,
          // A Frame made with someone's template credits it.
          ...(deps.mode === 'FRAME' && deps.studioTemplate?.usedId
            ? { templateId: deps.studioTemplate.usedId }
            : {}),
        };
        const created = await createPostMutation.mutateAsync(payload);
        const postId = created?.id;
        // Its own template, offered from it when its author turned that on.
        if (
          postId &&
          deps.mode === 'FRAME' &&
          deps.offerTemplate &&
          deps.studioTemplate
        ) {
          try {
            await studioTemplatesApi.create({
              name: deps.studioTemplate.name,
              structure: deps.studioTemplate.structure,
              postId,
              isPublic: true,
            });
          } catch (templateError) {
            logger.error('Failed to offer the Frame template:', templateError);
          }
        }
        if (postId && deps.interactiveDraft?.kind === 'poll') {
          try {
            await interactiveApi.createPoll({
              question: deps.interactiveDraft.question,
              options: [...deps.interactiveDraft.options],
              postId,
            });
          } catch (pollError) {
            logger.error('Failed to create post poll:', pollError);
            toast.error(t('createPost.interactive.poll_create_failed'));
          }
        }
        if (postId && deps.interactiveDraft?.kind === 'qna') {
          try {
            await interactiveApi.createQna({
              prompt: deps.interactiveDraft.prompt,
              postId,
            });
          } catch (qnaError) {
            logger.error('Failed to create post QnA:', qnaError);
            toast.error(t('createPost.interactive.qna_create_failed'));
          }
        }
        // The screen it was made on is left for good, asking nothing.
        await stepOffBackGuard();
        // Shared to one's story: the story editor opens with a card of the
        // post, as "Add to your story" does. A post that is not out yet, or
        // that cannot be shared, goes home as any post does.
        if (
          deps.mode === 'POST' &&
          deps.shareToStory &&
          created?.id &&
          !deps.scheduledAt &&
          canOfferStoryShare(created as Post)
        ) {
          const route = storyStartRoute({
            elements: [buildPostElement(postStoryCard(created as Post))],
          });
          navigate(route.to, route.options);
        } else {
          navigate('/');
        }
      }
    } catch (error: unknown) {
      // Upload and server errors carry technical, untranslated text: show
      // the app's own message instead.
      logger.error('Error creating content:', error);
      // A link the server would not take says why.
      const refused = apiErrorBody(error)?.message;
      // A refusal with a code of its own says why, in the reader's language.
      const coded = apiErrorCode(error);
      const codedText = coded
        ? t(`errors.codes.${coded}`, { defaultValue: '' })
        : '';
      toast.error(
        codedText ||
          t(
            error instanceof EditExportError
              ? 'createPost.upload.edit_export_error'
              : typeof refused === 'string' && LINK_REFUSALS.has(refused)
                ? `createPost.storyComposer.link_errors.${refused}`
                : typeof refused === 'string' &&
                    POST_SHARE_REFUSALS.has(refused)
                  ? `createPost.storyComposer.post_errors.${refused}`
                  : 'createPost.upload.publish_failed',
          ),
      );
    } finally {
      setShareStep(null);
      deps.setIsProcessingEdit(false);
    }
  };

  return {
    handleSubmit,
    shareStep,
    isPending: createPostMutation.isPending || createStoryMutation.isPending,
  };
}
