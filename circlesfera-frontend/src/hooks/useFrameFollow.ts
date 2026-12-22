import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { followsApi } from '../services';
import type { Post } from '../types';
import { tellFollowError } from '../utils/followError';
import { logger } from '../utils/logger';

/** Whether the viewer follows a Frame's author, and a way to follow. */
export interface FrameFollow {
  /** What the button offers: to follow, a request sent, or no button. */
  button: 'follow' | 'requested' | null;
  follow: () => void;
  isFollowing: boolean;
}

/**
 * Following the author of a Frame from the Frame. Whether they are followed
 * comes from the follow check the rest of the app keeps, so a change made on
 * another screen shows here too, and otherwise from the Frame's own answer:
 * no Frame asks for it.
 */
export function useFrameFollow(post: Post, isOwner: boolean): FrameFollow {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const username = post.profile.username ?? '';
  const queryKey = ['follow', username];
  // Reads what is kept and is told when it changes, without asking.
  const { data: kept } = useQuery({
    queryKey,
    queryFn: () => followsApi.check(username),
    enabled: false,
  });
  const status = kept?.data?.status ?? post.followStatus ?? 'NONE';

  const mutation = useMutation({
    // What the screen knows may be old: this never takes a follow or a
    // request away, and answers what there is after it.
    mutationFn: () => followsApi.follow(username),
    onSuccess: (result) => {
      queryClient.setQueryData(queryKey, result);
      queryClient.invalidateQueries({ queryKey: ['frames'] });
      queryClient.invalidateQueries({ queryKey: ['profile', username] });
    },
    onError: (error) => {
      logger.error('Failed to follow from a Frame', error);
      tellFollowError(error, t);
    },
  });

  let button: FrameFollow['button'] = null;
  if (!isOwner && status === 'NONE') button = 'follow';
  if (!isOwner && status === 'PENDING') button = 'requested';

  return {
    button,
    follow: () => {
      if (button === 'follow' && !mutation.isPending) mutation.mutate();
    },
    isFollowing: mutation.isPending,
  };
}
