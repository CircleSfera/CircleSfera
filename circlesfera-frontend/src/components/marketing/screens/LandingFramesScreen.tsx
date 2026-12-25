import {
  Bookmark,
  MessageCircle,
  MoreHorizontal,
  Music,
  Share2,
  VolumeX,
} from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import clouds from '../../../assets/marketing/photos/clouds.webp';
import lake from '../../../assets/marketing/photos/lake.webp';
import road from '../../../assets/marketing/photos/road.webp';
import { HeartIcon } from '../../HeartIcon';
import UserAvatar from '../../UserAvatar';
import { useScene } from '../useMotion';
import { PhoneNav } from './PhoneNav';
import { PhoneTopBar } from './PhoneTopBar';

const FRAMES = [
  { key: 'hills', name: 'sara', picture: lake, likes: 12400, comments: 318 },
  { key: 'sea', name: 'pablo', picture: clouds, likes: 8600, comments: 204 },
  { key: 'dunes', name: 'ana', picture: road, likes: 21300, comments: 562 },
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
          // A hair lower, so the top of the next one never shows at the end.
          y: 1,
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
    <div ref={root} className="absolute inset-0 flex flex-col bg-surface-base">
      <PhoneTopBar />
      {/* The edges are of the box around: Safari takes the height of a column's
          child from the whole width, its margins included. */}
      <div className="shrink-0 px-3 pt-3">
        <div
          data-m="frame"
          className="relative aspect-9/16 overflow-hidden rounded-xl border border-white/10 bg-black"
        >
          <span className="absolute right-4 top-4 z-10 flex h-11 w-11 items-center justify-center rounded-full bg-black/40 text-white">
            <VolumeX className="h-4.5 w-4.5" />
          </span>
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
                <div className="absolute inset-x-0 bottom-0 h-2/5 bg-linear-to-t from-black/80 via-black/40 to-transparent" />

                <div className="absolute bottom-4 right-2 flex flex-col items-center gap-0.5 text-xs font-semibold leading-none">
                  <span className="flex flex-col items-center gap-0.5">
                    <span className="relative flex h-11 w-11 items-center justify-center">
                      <HeartIcon className="h-6 w-6" />
                      <span
                        data-m={`liked-${index}`}
                        className="absolute inset-0 flex items-center justify-center opacity-0"
                      >
                        <HeartIcon liked className="h-6 w-6" />
                      </span>
                    </span>
                    <span className="drop-shadow-lg">{count(frame.likes)}</span>
                  </span>
                  <span className="flex min-h-11 min-w-11 flex-col items-center justify-center gap-1">
                    <MessageCircle
                      className="h-6 w-6 fill-white/20 drop-shadow-lg"
                      strokeWidth={1.8}
                    />
                    <span className="drop-shadow-lg">
                      {count(frame.comments)}
                    </span>
                  </span>
                  {[Share2, Bookmark, MoreHorizontal].map((Icon) => (
                    <span
                      key={Icon.displayName}
                      className="flex h-11 w-11 items-center justify-center"
                    >
                      <Icon className="h-6 w-6 drop-shadow-lg" />
                    </span>
                  ))}
                  <span
                    data-m="disc"
                    className="mt-0.5 h-7 w-7 overflow-hidden rounded-full border-2 border-surface-high bg-surface-raised shadow-2xl"
                  >
                    <UserAvatar alt="" name={frame.name} size="full" />
                  </span>
                </div>

                <div className="absolute bottom-4 left-0 right-12 flex flex-col px-4 pb-1.5">
                  <span className="flex items-center gap-2 text-sm font-bold">
                    <UserAvatar
                      alt=""
                      name={frame.name}
                      size="sm"
                      className="border border-white/20 shadow-lg"
                    />
                    <span className="flex min-h-11 min-w-11 items-center drop-shadow-lg">
                      {frame.name}
                    </span>
                    <span className="rounded-full border border-white/80 px-3 py-1 text-xs font-semibold">
                      {t('suggestions.follow')}
                    </span>
                  </span>
                  <span className="mb-1.5 text-xs drop-shadow-lg">
                    {t(`landing.screens.frames.${frame.key}`)}
                  </span>
                  <span className="-mb-3.5 flex min-h-11 items-center gap-1.5 text-xs font-medium drop-shadow-lg">
                    <Music className="h-3 w-3 shrink-0" />
                    <span className="text-base">
                      <span className="inline-block text-xs">
                        {t('frames.original_audio', { username: frame.name })}
                      </span>
                    </span>
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      <PhoneNav current="frames" />
    </div>
  );
}
