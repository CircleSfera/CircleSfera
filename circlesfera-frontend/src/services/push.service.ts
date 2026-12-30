import { apiClient } from './api';

export type PushSubscribePayload = {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
};

export const pushApi = {
  getPublicKey: () =>
    apiClient.get<{ publicKey?: string | null }>('/push/public-key'),
  subscribe: (subscription: PushSubscribePayload) =>
    apiClient.post('/push/subscribe', subscription),
  // Sent as the session ends too: refused, the session is not renewed for it,
  // as one that cannot be renewed signs the person out all over again.
  unsubscribe: (endpoint: string) =>
    apiClient.delete<{ count?: number }>(
      `/push/unsubscribe?endpoint=${encodeURIComponent(endpoint)}`,
      { _retry: true },
    ),
};
