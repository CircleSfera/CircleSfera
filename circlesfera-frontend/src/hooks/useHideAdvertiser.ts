import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import {
  HIDDEN_ADVERTISERS_QUERY_KEY,
  placementsApi,
} from '../services/placements.service';
import { apiErrorMessage } from '../utils/apiErrorMessage';
import { refreshSuggestedPosts } from '../utils/suggestedPosts';

interface Hidden {
  profileId: string;
  username: string;
  /** It was hidden from a story, which is what the person is told of. */
  isStory?: boolean;
}

/**
 * Hides everything an advertiser pays to show, its ads and its promoted posts
 * and stories, and takes it off the feeds on screen, which are read again
 * without it.
 */
export function useHideAdvertiser() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { mutate, isPending } = useMutation({
    mutationFn: ({ profileId }: Hidden) => placementsApi.hide(profileId),
    onSuccess: (_answer, { username, isStory }) => {
      toast.success(
        isStory
          ? t('hiddenAdvertisers.hidden_story', { username })
          : t('hiddenAdvertisers.hidden', { username }),
      );
      refreshSuggestedPosts(queryClient);
      void queryClient.invalidateQueries({
        queryKey: HIDDEN_ADVERTISERS_QUERY_KEY,
      });
    },
    onError: (error) => {
      toast.error(apiErrorMessage(error, t, 'hiddenAdvertisers.hide_error'));
    },
  });
  return { hideAdvertiser: mutate, isHiding: isPending };
}
