import type { CapturedScreen } from './AppCapture';

export const FEATURE_KEYS = [
  'feed',
  'frames',
  'direct',
  'live',
  'creator',
] as const;

export type FeatureKey = (typeof FEATURE_KEYS)[number];

export const FEATURE_SCREENS: Record<FeatureKey, CapturedScreen> = {
  feed: 'story',
  frames: 'frames',
  direct: 'chat',
  live: 'live',
  creator: 'creator',
};

/** The three things said of each feature, in order. */
export const FEATURE_POINTS = ['p1', 'p2', 'p3'] as const;
