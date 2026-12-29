import type { AdLanguage } from '@circlesfera/shared';
import type { WithdrawalConsentGiven } from '../components/payments/WithdrawalConsent';
import type { PaginatedResponse } from '../types';
import { apiClient } from './api';

// Types

export interface CreatorStats {
  postCount: number;
  frameCount: number;
  storyCount: number;
  followerCount: number;
  followingCount: number;
  totalLikes: number;
  totalComments: number;
  totalBookmarks: number;
  activePromotions: number;
  engagementRate: number;
  followerGrowth: number;
  totalReach: number;
  geoDistribution: { location: string; count: number }[];
  activityHours: { hour: number; count: number }[];
  insights: {
    // A weekday code (SUNDAY…SATURDAY); none when the week had no likes.
    bestDayToPost: string | null;
    bestHourToPost: number;
    retentionRate: number;
  };
}

// One day of the profile, as the server keeps it.
export interface CreatorChartDay {
  date: string;
  views: number;
  followers: number;
  reach: number;
}

export interface CreatorPost {
  id: string;
  caption: string | null;
  type: string;
  views: number;
  performanceScore: number;
  createdAt: string;
  media?: { url: string; type?: string }[];
  loops?: number;
  watchTime?: number;
  impressions?: number;
  shares?: number;
  totalDwellTime?: number;
  conversionRate?: number;
  _count: { likes: number; comments: number; bookmarks: number };
}

export interface CreatorStory {
  id: string;
  url: string;
  mediaType: string;
  expiresAt: string;
  createdAt: string;
  _count: { views: number; reactions: number };
}

// Why a post is not promoted: it is gone, still being checked, or not public.
export const NOT_PROMOTABLE = [
  'POST_NOT_FOUND',
  'CONTENT_UNDER_REVIEW',
  'PROMOTION_CONTENT_NOT_PUBLIC',
] as const;
// The same of a story, which may also be too close to its end to be promoted.
export const STORY_NOT_PROMOTABLE = [
  'STORY_NOT_FOUND',
  'CONTENT_UNDER_REVIEW',
  'PROMOTION_CONTENT_NOT_PUBLIC',
  'PROMOTION_STORY_ENDING_SOON',
] as const;
// A story that ends before the last of the days chosen begins: it can still
// be promoted for fewer.
export const LONGER_THAN_STORY = 'PROMOTION_LONGER_THAN_STORY';
export type NotPromotable =
  | (typeof NOT_PROMOTABLE)[number]
  | (typeof STORY_NOT_PROMOTABLE)[number]
  | typeof LONGER_THAN_STORY;

// Why a promotion that runs is shown to nobody: its post or its story cannot
// be promoted now, its Profile is suspended, or the bank disputes its payment.
export const NOT_SHOWN = [
  ...NOT_PROMOTABLE,
  'STORY_NOT_FOUND',
  'PROFILE_SUSPENDED',
  'PAYMENT_DISPUTED',
] as const;
export type NotShown = (typeof NOT_SHOWN)[number];

export interface CreatorPromotion {
  id: string;
  targetType: string;
  targetId: string;
  // Remaining budget in integer cents.
  budgetCents: number;
  dailyBudgetCents?: number | null;
  currency: string;
  status: string;
  startDate: string;
  endDate: string;
  // Times shown and charged: a person counts once a day.
  reach: number;
  // The different people it reached.
  peopleReached?: number;
  clicks: number;
  createdAt: string;
  // ISO codes joined by commas; none for everywhere.
  countries?: string | null;
  refundedAt?: string | null;
  // The bank disputes its payment, or took it back.
  disputedAt?: string | null;
  // What happens with the money a rejected one did not spend, when it is
  // known: given back, or on its way.
  moneyBack?: 'DONE' | 'UNDER_WAY' | null;
  // The rule a rejected one breaks, and the facts.
  rejectionRule?: string | null;
  rejectionReason?: string | null;
  // Why it runs and is shown to nobody, if so.
  notShown?: NotShown | null;
  target?: {
    caption?: string | null;
    thumbnail?: string | null;
    // The thumbnail is the video itself: its first frame shows.
    isVideo?: boolean;
    type?: string;
    // When a story ends.
    expiresAt?: string;
  } | null;
}

export interface CancelPromotionResult extends CreatorPromotion {
  refund?: {
    amount: number;
    currency: string;
    status: string;
  };
}

// API

export const creatorApi = {
  getStats: () => apiClient.get<CreatorStats>('creator/stats'),

  getActivityChart: () =>
    apiClient.get<CreatorChartDay[]>('creator/activity-chart'),

  getPosts: (page = 1, limit = 10, type?: string) =>
    apiClient.get<PaginatedResponse<CreatorPost>>('creator/posts', {
      params: { page, limit, type },
    }),

  getStories: (page = 1, limit = 10) =>
    apiClient.get<PaginatedResponse<CreatorStory>>('creator/stories', {
      params: { page, limit },
    }),

  getPromotions: (page = 1, limit = 10) =>
    apiClient.get<PaginatedResponse<CreatorPromotion>>('creator/promotions', {
      params: { page, limit },
    }),

  getPostInsights: (postId: string) =>
    apiClient.get<{
      post: CreatorPost;
      chart: { date: string; views: number }[];
    }>(`analytics/post/${postId}/insights`),

  // How one the person bought stands, once they come back from paying.
  getPromotionState: (id: string) =>
    apiClient.get<{ status: string }>(
      `creator/promotions/${encodeURIComponent(id)}/state`,
    ),

  // Whether promotions are on sale.
  getPromotionsOnSale: () =>
    apiClient.get<{ onSale: boolean }>('creator/promotions/on-sale'),

  // Before a promotion is bought: an estimate of the people it can be shown
  // to in the countries and languages chosen, as a rounded range (null when a country has
  // too few to say), and the exact most times its budget can show it.
  // `people` is the low end of the range, kept for older app bundles; the
  // app reads `peopleRange`. What is delivered is counted exactly afterwards.
  // It is asked of a post or of a story, never of both.
  getPromotionAudience: (
    params: {
      dailyBudget: number;
      durationDays: number;
      countries: string[];
      languages: AdLanguage[];
    } & (
      | { postId: string; storyId?: undefined }
      | { storyId: string; postId?: undefined }
    ),
  ) =>
    apiClient.get<{
      peopleRange: { from: number; to: number } | null;
      people: number | null;
      maxShows: number;
      // Why this post or story cannot be promoted, by its error code.
      notPromotable?: NotPromotable | null;
      // Of a story, when its promotion would end if it were bought now.
      endsAt?: string | null;
    }>('creator/promotions/audience', {
      params: {
        dailyBudget: params.dailyBudget,
        durationDays: params.durationDays,
        ...(params.storyId
          ? { storyId: params.storyId }
          : { postId: params.postId }),
        languages: params.languages.join(','),
        ...(params.countries.length
          ? { countries: params.countries.join(',') }
          : {}),
      },
    }),

  recordPromotionView: (promotionId: string) =>
    apiClient.post<{ success: boolean }>(
      `/creator/promotions/${promotionId}/view`,
    ),

  recordPromotionClick: (promotionId: string) =>
    apiClient.post<{ success: boolean }>(
      `/creator/promotions/${promotionId}/click`,
    ),

  createPromotion: (
    data: {
      targetType: string;
      targetId: string;
      // One of the fixed choices; the server works out the whole budget.
      dailyBudget: number;
      durationDays: number;
      currency?: string;
      // ISO codes from the closed list; none for everywhere.
      countries?: string[];
      // Those the people it reaches use the app in.
      languages: AdLanguage[];
    } & WithdrawalConsentGiven,
  ) =>
    apiClient.post<{ url: string; promotionId: string }>(
      'creator/promotions',
      data,
    ),

  trackFrameLoop: (postId: string) =>
    apiClient.post(`analytics/post/${postId}/loop`),

  trackFrameWatch: (postId: string, seconds: number) =>
    // No body: the endpoint reads `seconds` from the query string, and a JSON
    // `null` body is rejected by the server's strict JSON parser (400).
    apiClient.post(`analytics/post/${postId}/watch`, undefined, {
      params: { seconds },
    }),

  cancelPromotion: (id: string) =>
    apiClient.delete<CancelPromotionResult>(`creator/promotions/${id}`),

  pausePromotion: (id: string) =>
    apiClient.post<CreatorPromotion>(`creator/promotions/${id}/pause`),

  resumePromotion: (id: string) =>
    apiClient.post<CreatorPromotion>(`creator/promotions/${id}/resume`),

  updatePromotion: (
    id: string,
    data: {
      countries?: string[];
      endDate?: string;
      dailyBudget?: number;
    },
  ) => apiClient.patch(`creator/promotions/${id}`, data),

  getAudienceRetentionAnalytics: () =>
    apiClient.get<{
      avgDwellSeconds: number;
      totalInteractionsSampled: number;
      peakActivityHourUTC: number;
      hourlyDistribution: number[];
    }>('creator/analytics/retention'),

  getTopPerformingContent: (limit = 5) =>
    apiClient.get<
      {
        id: string;
        caption: string | null;
        views: number;
        performanceScore: number;
        likes: number;
        comments: number;
        bookmarks: number;
        thumbnailUrl: string | null;
        createdAt: string;
      }[]
    >('creator/analytics/top-posts', { params: { limit } }),

  exportAnalyticsCsv: (period = '30d') =>
    apiClient.get<string>('creator/analytics/export', {
      params: { period },
      responseType: 'text' as unknown as undefined,
    }),
};
