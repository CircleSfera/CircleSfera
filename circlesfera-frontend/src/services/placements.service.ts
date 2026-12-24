import { apiClient } from './api';

// What the server is told of an ad shown to the person. It counts for the
// person of the session, once a day, and only an ad it gave them. No path says
// "ad": the lists of ad blockers cut requests by that word.
export const placementsApi = {
  // Half of it was on screen for a second.
  seen: (id: string) =>
    apiClient.post<{ success: boolean }>(`/placements/${id}/seen`),
  // They opened its post, its author or where it leads.
  opened: (id: string) =>
    apiClient.post<{ success: boolean }>(`/placements/${id}/opened`),
};
