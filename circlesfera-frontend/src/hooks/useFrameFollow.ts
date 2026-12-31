import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { followsApi } from '../services';
import type { Post } from '../types';
import { tellFollowError } from '../utils/followError';
import { logger } from '../utils/logger';
import { queryKeys } from '../utils/queryKeys';

/** Whether the viewer follows a Frame's author, and a way to follow. */
export interface FrameFollow {
  /** What the button offers: to follow, a request sent, or no button. */
  button: 'follow' | 'requested' | null;
  follow: () => void;
  isFollowing: boolean;
}

/** The key of the follow check the app keeps for a Profile. */
export const followKey = (username: string) => queryKeys.follow(username);

/**
 * Brings the follow checks kept up to date with Frames the server has just
 * answered, so that a follow taken away on another device shows here. What is
 * kept stays when it is from after the Frames were asked for, as a tap made
 * meanwhile, which they know nothing of, and while one is on its way.
 */
export function learnFollows(
  queryClient: QueryClient,
  frames: Post[],
  askedAt: number,
) {
  for (const { followStatus: status, profile } of frames) {
    if (!status || !profile?.username) continue;
    const queryKey = followKey(profile.username);
    if (queryClient.isMutating({ mutationKey: queryKey }) > 0) continue;
    const kept = queryClient.getQueryState(queryKey);
    if (!kept?.data || kept.dataUpdatedAt >= askedAt) continue;
    queryClient.setQueryData(
      queryKey,
      { data: { status, following: status === 'ACCEPTED' } },
      { updatedAt: askedAt },
    );
  }
}

/**
 * Following the author of a Frame from the Frame. Whether they are followed
 * comes from the follow check the rest of the app keeps, so a change made on
 * another screen shows here too, and otherwise from the Frame's own answer:
 * no Frame asks for it. `learnFollows` keeps the newest of the two.
 */
export function useFrameFollow(post: Post, isOwner: boolean): FrameFollow {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const username = post.profile.username ?? '';
  const queryKey = followKey(username);
  // Reads what is kept and is told when it changes, without asking.
  const { data: kept } = useQuery({
    queryKey,
    queryFn: () => followsApi.check(username),
    enabled: false,
  });
  const status = kept?.data?.status ?? post.followStatus ?? 'NONE';

  const mutation = useMutation({
    mutationKey: queryKey,
    // What the screen knows may be old: this never takes a follow or a
    // request away, and answers what there is after it.
    mutationFn: () => followsApi.follow(username),
    onSuccess: (result) => {
      queryClient.setQueryData(queryKey, result);
      queryClient.invalidateQueries({ queryKey: queryKeys.frames() });
      queryClient.invalidateQueries({ queryKey: queryKeys.profile(username) });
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
