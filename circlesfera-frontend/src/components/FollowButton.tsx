import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { followsApi } from '../services';
import { tellFollowError } from '../utils/followError';
import { queryKeys } from '../utils/queryKeys';
import { Button } from './ui';

interface FollowButtonProps {
  username: string;
  // Fills the width it is given, for a row it shares with other buttons.
  fill?: boolean;
}

export default function FollowButton({
  username,
  fill = false,
}: FollowButtonProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const { data } = useQuery({
    queryKey: queryKeys.follow(username),
    queryFn: () => followsApi.check(username),
  });

  // Derive status from query data using useMemo instead of useEffect + useState
  const status = useMemo(() => {
    if (!data?.data) return 'NONE';
    return data.data.status || (data.data.following ? 'ACCEPTED' : 'NONE');
  }, [data]);

  const followMutation = useMutation({
    // Says that what is kept is about to change, until the server answers.
    mutationKey: queryKeys.follow(username),
    // Across a block the server does not know the account for a follow:
    // the button reads "Unblock" there, and unblocking is what it does.
    mutationFn: (user: string) =>
      status === 'BLOCKED' ? followsApi.unblock(user) : followsApi.toggle(user),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: queryKeys.follow(username) });
      const previousFollow = queryClient.getQueryData(
        queryKeys.follow(username),
      );

      // Optimistically assume accepted if currently NONE, otherwise NONE.
      // The server response will correct this to PENDING if the account is private.
      const newStatus = status === 'NONE' ? 'ACCEPTED' : 'NONE';
      queryClient.setQueryData(queryKeys.follow(username), {
        data: { status: newStatus, following: newStatus === 'ACCEPTED' },
      });

      return { previousFollow, following: status === 'NONE' };
    },
    onSuccess: (response) => {
      // From now on this is the newest there is, not what was expected.
      if (response.data?.status) {
        queryClient.setQueryData(queryKeys.follow(username), response);
      }
    },
    onError: (err, variables, context) => {
      console.error('Failed to toggle follow:', err, 'for user:', variables);
      tellFollowError(
        err,
        t,
        context?.following ? undefined : 'errors.generic.unknown',
      );
      if (context?.previousFollow) {
        queryClient.setQueryData(
          queryKeys.follow(username),
          context.previousFollow,
        );
      }
    },
    onSettled: (response) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.follow(username) });
      if (response?.data?.following || status !== 'NONE') {
        // Theirs counts the follow, and so does that of whoever follows.
        queryClient.invalidateQueries({ queryKey: queryKeys.profile() });
      }
    },
  });

  const getButtonText = () => {
    if (status === 'ACCEPTED') return t('profile.actions.following');
    if (status === 'PENDING') return t('profile.actions.requested');
    if (status === 'BLOCKED') return t('profile.actions.unblock');
    return t('profile.actions.follow');
  };

  const getButtonVariant = () => {
    if (status === 'ACCEPTED' || status === 'PENDING') {
      return 'secondary';
    }
    return 'primary';
  };

  return (
    <Button
      onClick={() => followMutation.mutate(username)}
      isLoading={followMutation.isPending}
      variant={getButtonVariant()}
      className={`${fill ? 'w-full min-w-0' : ''}`}
    >
      {getButtonText()}
    </Button>
  );
}
