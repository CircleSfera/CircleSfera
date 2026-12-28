import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import {
  HIDDEN_ADVERTISERS_QUERY_KEY,
  placementsApi,
} from '../services/placements.service';
import { apiErrorMessage } from '../utils/apiErrorMessage';
import { refreshSuggestedPosts } from '../utils/suggestedPosts';

/**
 * Hides everything an advertiser pays to show, its ads and its promoted posts,
 * and takes it off the feeds on screen, which are read again without it.
 */
export function useHideAdvertiser() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { mutate, isPending } = useMutation({
    mutationFn: ({ profileId }: { profileId: string; username: string }) =>
      placementsApi.hide(profileId),
    onSuccess: (_answer, { username }) => {
      toast.success(t('hiddenAdvertisers.hidden', { username }));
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
