import { DEFAULT_POST_SHAPE } from '@circlesfera/shared';
import type { MediaFile } from '../../hooks/useCreatePostState';
import { defaultFrameWindow } from '../../utils/frameClip';
import type { Composer } from './ComposerContext';

/** What a post or a Frame being made holds besides the files chosen. */
export type PostWork = Pick<
  Composer,
  | 'caption'
  | 'mediaFiles'
  | 'postShape'
  | 'frameSourceDurationSec'
  | 'altTextMap'
  | 'tagsMap'
  | 'location'
  | 'selectedAudio'
  | 'coverTimeMs'
  | 'coverImage'
  | 'interactiveDraft'
  | 'scheduledAt'
  | 'hideLikes'
  | 'turnOffComments'
  | 'isSensitive'
>;

/**
 * Whether a file would be lost: one just taken, or one edited with a filter, a
 * crop, something painted or a trim.
 */
function isWork(file: MediaFile, sourceSec: number): boolean {
  if (
    file.taken ||
    file.filter ||
    file.cropData ||
    file.overlayDataUrl ||
    file.canvasEdit
  ) {
    return true;
  }
  // A Frame comes with the longest window it may have: another is a trim.
  if (!file.videoData) return false;
  // The video of a post has a window only once it is trimmed.
  if (sourceSec <= 0) return true;
  const whole = defaultFrameWindow(sourceSec);
  return (
    file.videoData.muted ||
    file.videoData.startTime !== whole.startTime ||
    file.videoData.endTime !== whole.endTime
  );
}

/**
 * Whether anything was taken, written, edited or chosen for a post or a Frame,
 * which is lost by leaving. The files of the gallery alone are still there.
 */
export function hasPostWork(post: PostWork): boolean {
  if (post.mediaFiles.length === 0) return post.caption.trim() !== '';
  return (
    post.caption.trim() !== '' ||
    post.mediaFiles.some((m) => isWork(m, post.frameSourceDurationSec)) ||
    post.postShape !== DEFAULT_POST_SHAPE ||
    Object.values(post.altTextMap).some((text) => text.trim() !== '') ||
    Object.values(post.tagsMap).some((tags) => tags.length > 0) ||
    post.location !== '' ||
    post.selectedAudio !== null ||
    post.coverTimeMs !== null ||
    post.coverImage !== null ||
    post.interactiveDraft !== null ||
    post.scheduledAt !== '' ||
    post.hideLikes ||
    post.turnOffComments ||
    post.isSensitive
  );
}
