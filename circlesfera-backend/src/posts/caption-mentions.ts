import {
  extractMentionNames,
  MENTION_LIMIT_CAPTION,
} from '@circlesfera/shared';

/**
 * The usernames a caption mentions, by the shared rule (circlesfera-shared,
 * mentions.ts): without the "@", once each whatever its case, its first
 * MENTION_LIMIT_CAPTION only. An e-mail address is not one. The caption is
 * kept whole; a name past the limit is neither looked up nor told.
 */
export function captionMentions(caption?: string | null): string[] {
  return extractMentionNames(caption, MENTION_LIMIT_CAPTION);
}
