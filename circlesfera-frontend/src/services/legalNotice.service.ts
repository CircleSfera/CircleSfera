import { apiClient } from './api';

// The notice that the Privacy Policy and the Terms changed: the server
// stores that the person saw the version in force (LEGAL_TEXTS_VERSION).
// Saying it twice changes nothing.
export const legalNoticeApi = {
  markSeen: () =>
    apiClient
      .post<{ legalNoticeSeenVersion: string }>('users/me/legal-notice-seen')
      .then((response) => response.data),
};
