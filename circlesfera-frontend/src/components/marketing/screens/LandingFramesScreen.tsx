import {
  Bookmark,
  Heart,
  MessageCircle,
  MoreHorizontal,
  Music2,
  Share2,
} from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import aurora from '../../../assets/marketing/scenes/aurora.svg';
import city from '../../../assets/marketing/scenes/city.svg';
import dunes from '../../../assets/marketing/scenes/dunes.svg';
import UserAvatar from '../../UserAvatar';
import { PhoneStatusBar } from '../LandingPhone';
import { useScene } from '../useMotion';
import { PhoneNav } from './PhoneNav';

const FRAMES = [
  { key: 'hills', name: 'sara', picture: aurora, likes: 12400, comments: 318 },
  { key: 'city', name: 'pablo', picture: city, likes: 8600, comments: 204 },
  { key: 'dunes', name: 'ana', picture: dunes, likes: 21300, comments: 562 },
] as const;

// The first one comes again at the end, so the round has no jump.
const ROUND = [...FRAMES, FRAMES[0]];

function scene(timeline: gsap.core.Timeline) {
  timeline.fromTo(
    '[data-m=disc]',
    { rotation: 0 },
    { rotation: 900, duration: 10, ease: 'none' },
    0,
  );
  timeline.fromTo(
    '[data-m=picture]',
    { scale: 1 },
    { scale: 1.12, duration: 10, ease: 'none' },
    0,
  );
  FRAMES.forEach((_, index) => {
    const at = index * 3.2;
    timeline
      .fromTo(
        `[data-m=liked-${index}]`,
        { opacity: 0, scale: 0.4 },
        { opacity: 1, scale: 1, duration: 0.45, ease: 'back.out(3)' },
        at + 1.2,
      )
      .to(
        '[data-m=track]',
        {
          yPercent: (-100 / ROUND.length) * (index + 1),
          duration: 0.6,
          ease: 'power3.inOut',
        },
        at + 2.6,
      );
  });
}

/** Frames: videos that fill the screen, one swipe after another. */
export function LandingFramesScreen({ playing }: { playing: boolean }) {
  const { t, i18n } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  useScene(root, playing, scene);
  const count = (value: number) =>
    value.toLocaleString(i18n.language, {
      notation: 'compact',
      maximumFractionDigits: 1,
    });

  return (
    <div ref={root} className="absolute inset-0 overflow-hidden bg-black">
      <div className="absolute inset-x-0 top-0 z-10 bg-linear-to-b from-black/50 to-transparent">
        <PhoneStatusBar />
      </div>
      <div data-m="track" className="flex h-[400%] flex-col">
        {ROUND.map((frame, index) => (
          <div
            // The first one is twice in the round, in fixed places.
            key={`${frame.key}-${index < FRAMES.length ? 'first' : 'again'}`}
            className="relative flex-1 overflow-hidden text-white"
          >
            <img
              data-m="picture"
              src={frame.picture}
              alt=""
              className="absolute inset-0 h-full w-full object-cover"
            />
            <div className="absolute inset-x-0 bottom-0 h-2/5 bg-linear-to-t from-black/80 to-transparent" />

            <div className="absolute bottom-24 right-3 flex w-12 flex-col items-center gap-5 text-xs font-semibold">
              <span className="flex flex-col items-center gap-1">
                <span className="relative">
                  <Heart className="h-7 w-7" />
                  <Heart
                    data-m={`liked-${index}`}
                    className="absolute inset-0 h-7 w-7 fill-brand-secondary text-brand-secondary opacity-0"
                  />
                </span>
                {count(frame.likes)}
              </span>
              <span className="flex flex-col items-center gap-1">
                <MessageCircle className="h-7 w-7" />
                {count(frame.comments)}
              </span>
              <Share2 className="h-7 w-7" />
              <Bookmark className="h-7 w-7" />
              <MoreHorizontal className="h-7 w-7" />
              <span
                data-m="disc"
                className="h-8 w-8 rounded-full border-2 border-white/20"
              >
                <UserAvatar alt="" name={frame.name} size="full" />
              </span>
            </div>

            <div className="absolute bottom-24 left-4 right-18 grid gap-2">
              <span className="flex items-center gap-2.5 text-sm font-bold">
                <UserAvatar alt="" name={frame.name} size="sm" />
                {frame.name}
                <span className="rounded-full border border-white/60 px-3 py-1 text-xs font-semibold">
                  {t('profile.actions.follow')}
                </span>
              </span>
              <span className="text-sm">
                {t(`landing.screens.frames.${frame.key}`)}
              </span>
              <span className="flex items-center gap-1.5 text-xs text-white/80">
                <Music2 className="h-3.5 w-3.5" />
                {t('landing.screens.frames.sound', { username: frame.name })}
              </span>
            </div>
          </div>
        ))}
      </div>
      <PhoneNav current="frames" />
    </div>
  );
}
