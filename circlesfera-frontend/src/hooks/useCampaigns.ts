import type { AdCampaignView, AdsAccess } from '@circlesfera/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { creatorToast } from '../components/creator/creatorToast';
import { campaignsApi } from '../services/campaigns.service';
import {
  apiErrorMessage,
  isIdentityVerificationRequired,
} from '../utils/apiErrorMessage';
import { promptIdentityVerification } from '../utils/identityVerification';
import { sellsInApp } from '../utils/sellsInApp';

const CAMPAIGNS_KEY = ['creator', 'campaigns'] as const;
const LIST_KEY = [...CAMPAIGNS_KEY, 'list'] as const;

// How often a campaign being paid is read again: the notice of its payment
// takes a moment to come.
const BEING_PAID_MS = 5_000;

export function useCampaignList() {
  const query = useInfiniteQuery({
    queryKey: LIST_KEY,
    queryFn: ({ pageParam }) => campaignsApi.list(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor,
  });
  return {
    ...query,
    campaigns: query.data?.pages.flatMap((page) => page.data) ?? [],
  };
}

/** The posts of the Profile that may be advertised. */
export function useAdvertisablePosts() {
  const query = useInfiniteQuery({
    queryKey: [...CAMPAIGNS_KEY, 'posts'],
    queryFn: ({ pageParam }) => campaignsApi.posts(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor,
  });
  return {
    ...query,
    posts: query.data?.pages.flatMap((page) => page.data) ?? [],
  };
}

/**
 * Whether the campaigns are shown to this Profile at all: once the Ads
 * Manager is open, or when it has some already. In the apps, which sell
 * nothing, only when it has some.
 */
export function useCampaignsShown(): {
  isLoading: boolean;
  shown: boolean;
  /** Not known whether it has any: they could not be loaded. */
  failed: boolean;
  access: AdsAccess | undefined;
} {
  const access = useQuery({
    queryKey: [...CAMPAIGNS_KEY, 'access'],
    queryFn: campaignsApi.access,
    retry: 1,
  });
  const list = useCampaignList();
  const offered = access.data?.open === true && sellsInApp();
  return {
    // Only the first time: the list tells itself that it failed and tries
    // again, and must stay on the screen while it does.
    isLoading:
      access.isLoading || (list.isLoading && list.errorUpdateCount === 0),
    shown: offered || list.campaigns.length > 0,
    failed: list.errorUpdateCount > 0 && !list.data,
    access: access.data,
  };
}

export function useCampaign(id: string) {
  return useQuery({
    queryKey: [...CAMPAIGNS_KEY, id],
    queryFn: () => campaignsApi.get(id),
    refetchInterval: ({ state }) =>
      state.data?.beingPaid ? BEING_PAID_MS : false,
  });
}

export function useCampaignFigures(id: string) {
  return useQuery({
    queryKey: [...CAMPAIGNS_KEY, id, 'figures'],
    queryFn: () => campaignsApi.figures(id),
  });
}

/**
 * A change to a campaign or to something in it: every read of the campaigns
 * is asked again, also after a refusal, which may mean that what is on the
 * screen is old. The reason of a refusal is told.
 */
export function useCampaignChange<Input, Answer>(
  change: (input: Input) => Promise<Answer>,
  onDone?: (answer: Answer, input: Input) => void,
) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: change,
    onSuccess: (answer, input) => onDone?.(answer, input),
    onError: (error) => {
      if (isIdentityVerificationRequired(error)) {
        promptIdentityVerification(t, error);
        return;
      }
      creatorToast(
        apiErrorMessage(error, t, 'creator.campaigns.save_failed'),
        'error',
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: CAMPAIGNS_KEY }),
  });
}

export const RUNNING = ['IN_REVIEW', 'ACTIVE', 'PAUSED'];

export const isDraft = ({ status }: Pick<AdCampaignView, 'status'>) =>
  status === 'DRAFT';

export const isRunning = ({ status }: Pick<AdCampaignView, 'status'>) =>
  RUNNING.includes(status);
