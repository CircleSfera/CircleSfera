import type {
  AdCampaignFigures,
  AdCampaignPage,
  AdCampaignView,
  AdCheckout,
  AdInvoiceLink,
  AdObjective,
  AdPlacement,
  AdPostPage,
  AdSetView,
  AdsAccess,
  AdView,
  PayAdCampaignInput,
  RaiseAdBudgetInput,
} from '@circlesfera/shared';
import { apiClient } from './api';

const CAMPAIGNS = 'campaigns';

export interface CampaignInput {
  name: string;
  objective: AdObjective;
}

export interface AdSetInput {
  name: string;
  budgetType: AdSetView['budgetType'];
  /** Integer cents of euro, before VAT. */
  budgetCents: number;
  /** YYYY-MM-DD, in universal time; both days included. */
  startsOn: string;
  endsOn: string;
  countries: string[];
  languages: AdSetView['languages'];
  topics: string[];
  placements: AdPlacement[];
}

export interface CreativeInput {
  name: string;
  postId: string;
  destinationUrl: string | null;
  payerName: string | null;
  political: boolean;
}

const dataOf = async <T>(answer: Promise<{ data: T }>): Promise<T> =>
  (await answer).data;

// The campaigns of the Profile in use. No address says "ad" or "ads": the
// lists of ad blockers cut requests by those words.
export const campaignsApi = {
  access: () => dataOf<AdsAccess>(apiClient.get(`${CAMPAIGNS}/access`)),
  list: (cursor?: string) =>
    dataOf<AdCampaignPage>(apiClient.get(CAMPAIGNS, { params: { cursor } })),
  /** The posts an ad may show. */
  posts: (cursor?: string) =>
    dataOf<AdPostPage>(
      apiClient.get(`${CAMPAIGNS}/posts`, { params: { cursor } }),
    ),
  get: (id: string) =>
    dataOf<AdCampaignView>(apiClient.get(`${CAMPAIGNS}/${id}`)),
  /** What it got for its money. */
  figures: (id: string) =>
    dataOf<AdCampaignFigures>(apiClient.get(`${CAMPAIGNS}/${id}/figures`)),
  create: (input: CampaignInput) =>
    dataOf<AdCampaignView>(apiClient.post(CAMPAIGNS, input)),
  update: (id: string, input: Partial<CampaignInput>) =>
    dataOf<AdCampaignView>(apiClient.patch(`${CAMPAIGNS}/${id}`, input)),
  remove: (id: string) => dataOf(apiClient.delete(`${CAMPAIGNS}/${id}`)),

  createSet: (campaignId: string, input: AdSetInput) =>
    dataOf<AdSetView>(apiClient.post(`${CAMPAIGNS}/${campaignId}/sets`, input)),
  updateSet: (id: string, input: Partial<AdSetInput>) =>
    dataOf<AdSetView>(apiClient.patch(`${CAMPAIGNS}/sets/${id}`, input)),
  removeSet: (id: string) =>
    dataOf(apiClient.delete(`${CAMPAIGNS}/sets/${id}`)),

  createCreative: (setId: string, input: CreativeInput) =>
    dataOf<AdView>(
      apiClient.post(`${CAMPAIGNS}/sets/${setId}/creatives`, input),
    ),
  updateCreative: (id: string, input: Partial<CreativeInput>) =>
    dataOf<AdView>(apiClient.patch(`${CAMPAIGNS}/creatives/${id}`, input)),
  removeCreative: (id: string) =>
    dataOf(apiClient.delete(`${CAMPAIGNS}/creatives/${id}`)),

  /** The page to pay a draft on. */
  pay: (id: string, input: PayAdCampaignInput) =>
    dataOf<AdCheckout>(apiClient.post(`${CAMPAIGNS}/${id}/payment`, input)),
  /** The page to pay a larger budget of a paid campaign on. */
  raiseBudget: (id: string, input: RaiseAdBudgetInput) =>
    dataOf<AdCheckout>(apiClient.post(`${CAMPAIGNS}/${id}/budget`, input)),
  /** Gives up the payment that is open. */
  giveUpPayment: (id: string) =>
    dataOf<AdCampaignView>(apiClient.delete(`${CAMPAIGNS}/${id}/payment`)),
  /** Ends a paid campaign for good. */
  cancel: (id: string) =>
    dataOf<AdCampaignView>(apiClient.post(`${CAMPAIGNS}/${id}/cancellation`)),
  invoice: (id: string, paymentId: string) =>
    dataOf<AdInvoiceLink>(
      apiClient.get(`${CAMPAIGNS}/${id}/payments/${paymentId}/invoice`),
    ),
  creditNote: (id: string, paymentId: string) =>
    dataOf<AdInvoiceLink>(
      apiClient.get(`${CAMPAIGNS}/${id}/payments/${paymentId}/credit-note`),
    ),
};
