import {
  BarChart3,
  Clapperboard,
  Home,
  type LucideIcon,
  MessageCircle,
  Radio,
} from 'lucide-react';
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

/** The icon of each part, the one the app's own menu gives it. */
export const FEATURE_ICONS: Record<FeatureKey, LucideIcon> = {
  feed: Home,
  frames: Clapperboard,
  direct: MessageCircle,
  live: Radio,
  creator: BarChart3,
};

/** The three things said of each feature, in order. */
export const FEATURE_POINTS = ['p1', 'p2', 'p3'] as const;
