import type { MediaFile } from '../../hooks/useCreatePostState';
import { defaultFrameWindow } from '../../utils/frameClip';
import type { Composer } from './ComposerContext';

/** What a post or a Frame being made holds besides the files chosen. */
export type PostWork = Pick<
  Composer,
  | 'caption'
  | 'mediaFiles'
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

/** Whether a file was edited: a filter, a crop, something painted, a trim. */
function isEdited(file: MediaFile, sourceSec: number): boolean {
  if (file.filter || file.cropData || file.overlayDataUrl || file.canvasEdit) {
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
 * Whether anything was written, edited or chosen for a post or a Frame, which
 * is lost by leaving. The files alone are still in the gallery.
 */
export function hasPostWork(post: PostWork): boolean {
  if (post.mediaFiles.length === 0) return post.caption.trim() !== '';
  return (
    post.caption.trim() !== '' ||
    post.mediaFiles.some((m) => isEdited(m, post.frameSourceDurationSec)) ||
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
