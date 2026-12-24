import { type ComponentType, useRef } from 'react';
import type { FeatureKey } from './features';
import { LandingPhone } from './LandingPhone';
import { LandingChatScreen } from './screens/LandingChatScreen';
import { LandingCreatorScreen } from './screens/LandingCreatorScreen';
import { LandingFeedScreen } from './screens/LandingFeedScreen';
import { LandingFramesScreen } from './screens/LandingFramesScreen';
import { LandingLiveScreen } from './screens/LandingLiveScreen';
import { useOnScreen } from './useMotion';

/** The screen of each part of the app, drawn with the app's own pieces. */
export const SCREENS: Record<
  FeatureKey,
  ComponentType<{ playing: boolean }>
> = {
  feed: LandingFeedScreen,
  frames: LandingFramesScreen,
  direct: LandingChatScreen,
  live: LandingLiveScreen,
  creator: LandingCreatorScreen,
};

/** A phone with one part of the app, alive while it is being looked at. */
export function LandingScreen({
  feature,
  className,
}: {
  feature: FeatureKey;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const playing = useOnScreen(root);
  const Screen = SCREENS[feature];
  return (
    <div ref={root} className={className}>
      <LandingPhone>
        <Screen playing={playing} />
      </LandingPhone>
    </div>
  );
}
