import { CircleQuestionMark, Ellipsis, Heart, X } from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import concert from '../../../assets/marketing/photos/concert.webp';
import { LiveCommentLine, LiveHost, LiveStatus } from '../../live/LivePieces';
import { PhoneStatusBar } from '../LandingPhone';
import { useScene } from '../useMotion';

const COMMENTS = [
  { key: 'c1', name: 'marta' },
  { key: 'c2', name: 'pablo' },
  { key: 'c3', name: 'sara' },
  { key: 'c4', name: 'ana' },
] as const;
const REACTIONS = ['🔥', '❤️', '👏', '🚀', '⭐'];
const RISING = ['❤️', '🔥', '❤️', '👏', '❤️', '⭐', '❤️', '🔥'].map(
  (emoji, place) => ({ id: `rising-${place}`, emoji }),
);
const VIEWERS = { from: 184, to: 231 };

function scene(
  timeline: gsap.core.Timeline,
  root: HTMLElement,
  gsap: typeof import('gsap').gsap,
) {
  const viewers = root.querySelector('[data-m=viewers] .tabular-nums');
  const seen = { count: VIEWERS.from };
  timeline
    .fromTo(
      '[data-m=light]',
      { opacity: 0.15, rotation: -7 },
      {
        opacity: 0.6,
        rotation: 7,
        duration: 2,
        stagger: 0.5,
        repeat: 3,
        yoyo: true,
        ease: 'sine.inOut',
      },
      0,
    )
    .to(
      seen,
      {
        count: VIEWERS.to,
        duration: 7,
        ease: 'none',
        onUpdate: () => {
          if (viewers) viewers.textContent = String(Math.round(seen.count));
        },
      },
      0,
    )
    .fromTo(
      '[data-m=comment]',
      { autoAlpha: 0, y: 14 },
      { autoAlpha: 1, y: 0, duration: 0.4, stagger: 1.4, ease: 'power2.out' },
      0.4,
    )
    // Measured in their own height, so they rise as far at any size.
    .fromTo(
      '[data-m=rising]',
      { yPercent: 0, xPercent: 0, scale: 0.6 },
      {
        yPercent: -900,
        xPercent: () => gsap.utils.random(-45, 45),
        scale: 1.1,
        duration: 2.6,
        stagger: 0.75,
        ease: 'power1.out',
      },
      0.6,
    )
    .fromTo(
      '[data-m=rising]',
      { autoAlpha: 0 },
      { autoAlpha: 1, duration: 0.25, stagger: 0.75 },
      0.6,
    )
    .to('[data-m=rising]', { autoAlpha: 0, duration: 0.8, stagger: 0.75 }, 2.4);
}

/** Live: a concert at home, with those who watch writing and reacting. */
export function LandingLiveScreen({ playing }: { playing: boolean }) {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  useScene(root, playing, scene);

  return (
    <div ref={root} className="absolute inset-0 overflow-hidden bg-black">
      {/* Upright and whole, as the camera takes it, with black around it. */}
      <div className="absolute inset-x-0 top-1/2 aspect-9/16 -translate-y-1/2 overflow-hidden">
        <img
          src={concert}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
        />
        {['left-[8%]', 'left-[38%]', 'left-[66%]'].map((place) => (
          <span
            key={place}
            data-m="light"
            className={`absolute top-0 h-3/5 w-1/4 origin-top bg-linear-to-b from-brand-primary to-transparent opacity-15 blur-2xl ${place}`}
          />
        ))}
        <div className="absolute inset-x-0 top-0 h-36 bg-linear-to-b from-black/55 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 h-[45%] bg-linear-to-t from-black/75 via-black/30 to-transparent" />
      </div>
      <PhoneStatusBar />

      <div className="absolute inset-x-3 top-14 flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 pt-1.5">
          <LiveHost username="pedro" title={t('landing.screens.live.title')} />
          <span data-m="viewers">
            <LiveStatus viewers={VIEWERS.to} />
          </span>
        </div>
        <span className="live-icon flex h-11 w-11 shrink-0 items-center justify-center text-white">
          <X className="h-7 w-7" />
        </span>
      </div>

      <div className="absolute bottom-44 right-6 h-9 w-9">
        {RISING.map(({ id, emoji }) => (
          <span
            key={id}
            data-m="rising"
            className="invisible absolute inset-0 flex items-center justify-center text-3xl"
          >
            {emoji === '❤️' ? (
              <Heart className="h-8 w-8 fill-brand-secondary text-brand-secondary" />
            ) : (
              emoji
            )}
          </span>
        ))}
      </div>

      <div className="absolute inset-x-0 bottom-0 px-3 pb-3">
        <div className="mb-2">
          {COMMENTS.map(({ key, name }) => (
            <div key={key} data-m="comment" className="max-w-[85%] p-1">
              <LiveCommentLine
                username={name}
                message={t(`landing.screens.live.${key}`)}
              />
            </div>
          ))}
        </div>
        <div className="mb-2 flex items-center gap-2 text-2xl">
          {REACTIONS.map((emoji) => (
            <span
              key={emoji}
              className="live-icon flex h-11 w-11 items-center justify-center"
            >
              <span>{emoji}</span>
            </span>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <span
            data-field
            className="live-field flex h-12 flex-1 items-center rounded-full px-4 text-base text-white/75"
          >
            {t('live.chat_placeholder')}
          </span>
          <span className="live-icon flex h-11 w-11 items-center justify-center text-white">
            <CircleQuestionMark className="h-6 w-6" />
          </span>
          <span className="live-icon flex h-11 w-11 items-center justify-center text-white">
            <Ellipsis className="h-6 w-6" />
          </span>
        </div>
      </div>
    </div>
  );
}
