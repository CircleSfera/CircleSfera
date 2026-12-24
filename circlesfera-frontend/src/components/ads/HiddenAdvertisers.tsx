import type { HiddenAdvertiser } from '@circlesfera/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';
import {
  ADS_CONSENT_QUERY_KEY,
  adsConsentApi,
} from '../../services/adsConsent.service';
import {
  HIDDEN_ADVERTISERS_QUERY_KEY,
  placementsApi,
} from '../../services/placements.service';
import { apiErrorMessage } from '../../utils/apiErrorMessage';
import { ErrorState } from '../ErrorEmptyStates';
import UserAvatar from '../UserAvatar';
import { Button } from '../ui';

/**
 * Settings → Ads: the advertisers the person asked not to see, each with the
 * way back. Without any, it says how one is hidden, unless they are shown no
 * ads at all.
 */
export default function HiddenAdvertisers() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data, isError, refetch } = useQuery({
    queryKey: HIDDEN_ADVERTISERS_QUERY_KEY,
    queryFn: placementsApi.hidden,
  });
  const { data: consent } = useQuery({
    queryKey: ADS_CONSENT_QUERY_KEY,
    queryFn: adsConsentApi.status,
    retry: false,
  });
  const showAgain = useMutation({
    mutationFn: ({ profileId }: HiddenAdvertiser) =>
      placementsApi.showAgain(profileId),
    onSuccess: (_answer, { profileId, username }) => {
      queryClient.setQueryData<HiddenAdvertiser[]>(
        HIDDEN_ADVERTISERS_QUERY_KEY,
        (list) => list?.filter((one) => one.profileId !== profileId),
      );
      toast.success(t('hiddenAdvertisers.shown', { username }));
    },
    onError: (error) => {
      toast.error(apiErrorMessage(error, t, 'hiddenAdvertisers.show_error'));
    },
  });

  if (!data && !isError) return null;
  if (!data?.length && consent?.personalisationAllowed === false) return null;
  return (
    <section
      className="max-w-xl space-y-4"
      aria-labelledby="hidden-advertisers-title"
    >
      <div className="space-y-2">
        <h2
          id="hidden-advertisers-title"
          className="text-lg font-semibold text-white tracking-tight"
        >
          {t('hiddenAdvertisers.title')}
        </h2>
        <p className="text-sm text-white/60 leading-relaxed">
          {t('hiddenAdvertisers.description')}
        </p>
      </div>
      {!data ? (
        // A list that did not load is not an empty one.
        <ErrorState
          message={t('hiddenAdvertisers.load_error')}
          onRetry={() => void refetch()}
        />
      ) : data.length === 0 ? (
        <p className="text-sm text-white/60">{t('hiddenAdvertisers.none')}</p>
      ) : (
        <ul className="space-y-2">
          {data.map((one) => (
            <li
              key={one.profileId}
              className="flex items-center justify-between gap-3 rounded-xl border border-white/5 bg-white/2 p-3"
            >
              <div className="flex min-w-0 items-center gap-3">
                <UserAvatar
                  src={one.avatar ?? undefined}
                  alt={one.username}
                  size="md"
                  className="w-10 h-10 rounded-full object-cover shrink-0"
                />
                {/* Whole, never cut: it is what says who was hidden. */}
                <p className="min-w-0 text-sm font-semibold text-white wrap-anywhere">
                  {one.username}
                </p>
              </div>
              <Button
                variant="outline"
                onClick={() => showAgain.mutate(one)}
                isLoading={
                  showAgain.isPending &&
                  showAgain.variables.profileId === one.profileId
                }
                disabled={showAgain.isPending}
                className="shrink-0"
              >
                {t('hiddenAdvertisers.show')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
