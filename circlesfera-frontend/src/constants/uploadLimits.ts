// The limits the app and the server share; the server and nginx's
// `client_max_body_size` follow the same upload size.
export {
  FRAME_MAX_DURATION_SEC,
  FRAME_MIN_DURATION_SEC,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_MB,
  POST_MAX_DURATION_SEC,
  POST_MAX_MEDIA_ITEMS,
  STORY_MAX_DURATION_SEC,
} from '@circlesfera/shared';

/** The longest a file is read to find how long it lasts, in ms. */
const PROBE_LIMIT_MS = 10_000;

/**
 * How long a video lasts, in seconds, read from the file itself. A video just
 * recorded may not say it, and the browser gives an endless one until it has
 * read it to its end: it is sent there, and then it knows.
 */
export function probeVideoDuration(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    const settle = (answer: () => void) => {
      clearTimeout(limit);
      video.onloadedmetadata = null;
      video.ondurationchange = null;
      video.ontimeupdate = null;
      video.onerror = null;
      video.removeAttribute('src');
      URL.revokeObjectURL(url);
      answer();
    };
    const limit = setTimeout(
      () => settle(() => reject(new Error('probe_failed'))),
      PROBE_LIMIT_MS,
    );
    const read = () => {
      const { duration } = video;
      if (duration === Number.POSITIVE_INFINITY) {
        // Past any end: the browser stops at the real one.
        if (video.currentTime === 0) {
          video.currentTime = Number.MAX_SAFE_INTEGER;
        }
        return;
      }
      if (duration > 0) settle(() => resolve(duration));
      else settle(() => reject(new Error('invalid_duration')));
    };
    video.preload = 'metadata';
    video.onloadedmetadata = () => {
      video.ondurationchange = read;
      video.ontimeupdate = read;
      read();
    };
    video.onerror = () => settle(() => reject(new Error('probe_failed')));
    video.src = url;
  });
}
