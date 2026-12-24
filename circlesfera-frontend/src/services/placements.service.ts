import type { AdPlacement, HiddenAdvertiser } from '@circlesfera/shared';
import { apiClient } from './api';

// What the server is told of an ad shown to the person. It counts for the
// person of the session, once a day, where they say, and only an ad it gave them. No path says
// "ad": the lists of ad blockers cut requests by that word.
export const placementsApi = {
  // Half of it was on screen for a second.
  seen: (id: string, placement: AdPlacement) =>
    apiClient.post<{ success: boolean }>(`/placements/${id}/seen`, {
      placement,
    }),
  // They opened its post, its author or where it leads.
  opened: (id: string, placement: AdPlacement) =>
    apiClient.post<{ success: boolean }>(`/placements/${id}/opened`, {
      placement,
    }),
  // The advertisers the person does not want to see, for all their Profiles.
  hidden: () =>
    apiClient
      .get<HiddenAdvertiser[]>('/placements/hidden')
      .then((response) => response.data),
  hide: (profileId: string) =>
    apiClient.put<{ success: boolean }>(`/placements/hidden/${profileId}`),
  showAgain: (profileId: string) =>
    apiClient.delete<{ success: boolean }>(`/placements/hidden/${profileId}`),
};

export const HIDDEN_ADVERTISERS_QUERY_KEY = ['hidden-advertisers'] as const;
