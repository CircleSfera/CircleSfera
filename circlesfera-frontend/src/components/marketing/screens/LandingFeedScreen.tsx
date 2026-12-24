import { Heart, X } from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import city from '../../../assets/marketing/scenes/city.svg';
import dunes from '../../../assets/marketing/scenes/dunes.svg';
import UserAvatar from '../../UserAvatar';
import { PhoneStatusBar } from '../LandingPhone';
import { useScene } from '../useMotion';
import { PhoneHome } from './PhoneHome';

// Where the picture of the first story is: the story opens from there.
const FIRST_STORY = '37% 26%';

function scene(timeline: gsap.core.Timeline) {
  timeline
    // Down to the post, and back up to the stories.
    .fromTo(
      '[data-m=page]',
      { yPercent: 0 },
      { yPercent: -9, duration: 0.7, ease: 'power2.inOut' },
      0.2,
    )
    .to(
      '[data-m=page]',
      { yPercent: 0, duration: 0.6, ease: 'power2.inOut' },
      1.8,
    )
    .fromTo(
      '[data-m=pop]',
      { scale: 0, autoAlpha: 1 },
      { scale: 1, duration: 0.45, ease: 'back.out(2.4)' },
      0.8,
    )
    .to('[data-m=liked]', { opacity: 1, duration: 0.1 }, 0.9)
    .fromTo(
      '[data-m=like]',
      { scale: 0.7 },
      { scale: 1, duration: 0.5, ease: 'back.out(3)' },
      0.9,
    )
    .to('[data-m=pop]', { autoAlpha: 0, scale: 1.3, duration: 0.3 }, 1.5)
    .to(
      '[data-m=first]',
      { scale: 0.88, duration: 0.14, repeat: 1, yoyo: true },
      2.4,
    )
    .set('[data-m=story]', { autoAlpha: 1 }, 2.6)
    .fromTo(
      '[data-m=story]',
      { clipPath: `circle(0% at ${FIRST_STORY})` },
      {
        clipPath: `circle(125% at ${FIRST_STORY})`,
        duration: 0.6,
        ease: 'power2.inOut',
      },
      2.6,
    )
    .fromTo(
      '[data-m=bar-1]',
      { scaleX: 0 },
      { scaleX: 1, duration: 2.6, ease: 'none' },
      3,
    )
    .fromTo(
      '[data-m=picture-1]',
      { scale: 1 },
      { scale: 1.1, duration: 2.8, ease: 'none' },
      3,
    )
    .fromTo(
      '[data-m=picture-2]',
      { autoAlpha: 0 },
      { autoAlpha: 1, duration: 0.2 },
      5.6,
    )
    .fromTo(
      '[data-m=bar-2]',
      { scaleX: 0 },
      { scaleX: 1, duration: 2.6, ease: 'none' },
      5.6,
    )
    .to(
      '[data-m=story]',
      {
        clipPath: `circle(0% at ${FIRST_STORY})`,
        duration: 0.5,
        ease: 'power2.inOut',
      },
      8.2,
    )
    .set('[data-m=story]', { autoAlpha: 0 })
    .to('[data-m=liked]', { opacity: 0, duration: 0.3 }, 9.2);
}

/** Home: the stories on top, a post under them, and a story being opened. */
export function LandingFeedScreen({ playing }: { playing: boolean }) {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  useScene(root, playing, scene);

  return (
    <div ref={root} className="absolute inset-0 flex flex-col bg-surface-base">
      <PhoneHome
        overPicture={
          <span
            data-m="pop"
            className="invisible absolute inset-0 flex items-center justify-center"
          >
            <Heart className="h-24 w-24 fill-brand-secondary text-brand-secondary drop-shadow-2xl" />
          </span>
        }
      />

      <div
        data-m="story"
        className="invisible absolute inset-0 z-30 overflow-hidden bg-black"
      >
        <img
          data-m="picture-1"
          src={dunes}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
        />
        <img
          data-m="picture-2"
          src={city}
          alt=""
          className="absolute inset-0 h-full w-full object-cover opacity-0"
        />
        <div className="absolute inset-x-0 top-0 bg-linear-to-b from-black/60 to-transparent pb-8">
          <PhoneStatusBar />
          <div className="flex gap-1 px-4 pt-1">
            {['bar-1', 'bar-2'].map((bar) => (
              <span
                key={bar}
                className="h-0.5 flex-1 overflow-hidden rounded-full bg-white/30"
              >
                <span
                  data-m={bar}
                  className="block h-full origin-left scale-x-0 bg-white"
                />
              </span>
            ))}
          </div>
          <div className="mt-3 flex items-center gap-2.5 px-4 text-white">
            <UserAvatar alt="" name="marta" size="sm" />
            <span className="flex-1 text-sm font-semibold">
              marta <span className="font-normal text-white/80">2h</span>
            </span>
            <X className="h-6 w-6" />
          </div>
        </div>
        <div className="absolute inset-x-4 bottom-7 flex items-center gap-3 text-white">
          <span className="flex h-12 flex-1 items-center rounded-full border border-white/20 bg-black/40 px-4 text-base text-white/60">
            {t('story.reply_placeholder')}
          </span>
          <Heart className="h-7 w-7" />
        </div>
      </div>
    </div>
  );
}
