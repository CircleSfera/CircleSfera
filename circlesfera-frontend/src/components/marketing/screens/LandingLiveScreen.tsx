import { Eye, Heart, X } from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import stage from '../../../assets/marketing/scenes/stage.svg';
import { LiveCommentLine, LiveHost } from '../../live/LivePieces';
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
  const viewers = root.querySelector('[data-m=viewers]');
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
      <img
        src={stage}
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
      <div className="absolute inset-x-0 bottom-0 h-1/2 bg-linear-to-t from-black/80 to-transparent" />
      <PhoneStatusBar />

      <div className="relative flex items-center gap-2 px-4 pt-1">
        <LiveHost username="pedro" title={t('landing.screens.live.title')} />
        <span className="ml-1 flex h-6 items-center rounded-sm bg-red-600 px-1.5 text-xs font-bold uppercase tracking-wide text-white">
          {t('live.now')}
        </span>
        <span className="flex h-6 items-center gap-1 rounded-sm bg-black/45 px-1.5 text-xs font-bold tabular-nums text-white">
          <Eye className="h-3.5 w-3.5" />
          <span data-m="viewers">{VIEWERS.to}</span>
        </span>
        <X className="ml-auto h-7 w-7 text-white" />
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

      <div className="absolute inset-x-4 bottom-7 grid gap-3">
        <div className="grid max-w-[80%] gap-2.5">
          {COMMENTS.map(({ key, name }) => (
            <div key={key} data-m="comment">
              <LiveCommentLine
                username={name}
                message={t(`landing.screens.live.${key}`)}
              />
            </div>
          ))}
        </div>
        <div className="flex gap-4 text-2xl">
          {REACTIONS.map((emoji) => (
            <span key={emoji}>{emoji}</span>
          ))}
        </div>
        <span className="live-field flex h-12 items-center rounded-full px-4 text-base text-white/80">
          {t('live.chat_placeholder')}
        </span>
      </div>
    </div>
  );
}
