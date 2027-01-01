import {
  shouldBlur,
  type ViewerContent,
} from '../common/content/viewer-content.js';

type SharedPost = { contentRating?: string | null; profileId?: string };

const postOf = (message: object | undefined) =>
  (message as { post?: SharedPost | null } | undefined)?.post;

/** Whether the message shares a post rated mature. */
export const isMature = (message: object | undefined): boolean =>
  postOf(message)?.contentRating === 'MATURE';

/**
 * A message with the post it shares saying whether it shows blurred to its
 * reader. When what the reader asked for is unknown, a mature post does.
 */
export function withPostBlur<T extends object>(
  message: T,
  content: ViewerContent | null | undefined,
  readerProfileId?: string,
): T {
  const post = postOf(message);
  if (!post) return message;
  return {
    ...message,
    post: {
      ...post,
      shouldBlurSensitive: shouldBlur(
        post,
        content ?? { allowMature: false, blurSensitiveContent: true },
        readerProfileId,
      ),
    },
  };
}
