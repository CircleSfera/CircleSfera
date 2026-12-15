import { LEGAL_NOTICE_SEEN } from '@circlesfera/shared';
import { apiClient } from './api';

// The notice that the Privacy Policy and the Terms changed: the server
// stores which notice the person saw, LEGAL_NOTICE_SEEN (the version in force
// with the revision of its notice). Saying it twice changes nothing.
export const legalNoticeApi = {
  markSeen: () =>
    apiClient
      .post<{ legalNoticeSeenVersion: string; legalNoticeSeen: string }>(
        'users/me/legal-notice-seen',
        { seen: LEGAL_NOTICE_SEEN },
      )
      .then((response) => response.data),
};
