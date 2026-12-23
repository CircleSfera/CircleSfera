import type {
  AdReviewItem,
  AdReviewStatus,
  DecideAdInput,
} from '@circlesfera/shared';
import type { PaginatedResponse } from '../types';
import { apiClient } from './api';

const QUEUE = 'admin/creatives';

// The ads staff review before they are shown, in the Backoffice. Named
// "creatives", as in the Ads Manager: the lists of ad blockers cut requests
// that say "ads".
export const creativeReviewApi = {
  async list(
    status: AdReviewStatus,
    page: number,
    limit: number,
  ): Promise<PaginatedResponse<AdReviewItem>> {
    const { data } = await apiClient.get(QUEUE, {
      params: { status, page, limit },
    });
    return data;
  },
  async decide(id: string, decision: DecideAdInput): Promise<AdReviewItem> {
    const { data } = await apiClient.patch(`${QUEUE}/${id}`, decision);
    return data;
  },
};
