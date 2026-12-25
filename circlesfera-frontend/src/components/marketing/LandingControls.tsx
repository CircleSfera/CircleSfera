import { EyeOff, UserX, X } from 'lucide-react';
import { type ReactNode, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import cake from '../../assets/marketing/photos/cake.webp';
import clouds from '../../assets/marketing/photos/clouds.webp';
import lake from '../../assets/marketing/photos/lake.webp';
import UserAvatar from '../UserAvatar';
import { ITEM_TITLE, SECTION_TITLE } from './titles';
import { type Motion, revealOnScroll, useMotion } from './useMotion';

const CONTROLS = ['not_interested', 'author', 'words', 'following'] as const;

/** Three things in a row, the one in the middle taken away. */
function TakenAway({
  icon: Icon,
  children,
}: {
  icon: typeof EyeOff;
  children: [ReactNode, ReactNode, ReactNode];
}) {
  const [before, gone, after] = children;
  return (
    <>
      {before}
      <span className="relative">
        <span data-m="gone" className="block opacity-25 grayscale">
          {gone}
        </span>
        <span
          data-m="mark"
          className="absolute inset-0 flex items-center justify-center text-white"
        >
          <Icon size={22} strokeWidth={2} />
        </span>
      </span>
      {after}
    </>
  );
}

function Picture({ src }: { src: string }) {
  return (
    <img
      src={src}
      alt=""
      className="h-20 w-16 rounded-xl border border-white/10 object-cover"
    />
  );
}

/** What each control does, drawn with the pieces of the app itself. */
function ControlPicture({ control }: { control: (typeof CONTROLS)[number] }) {
  const { t } = useTranslation();
  switch (control) {
    case 'not_interested':
      return (
        <TakenAway icon={EyeOff}>
          <Picture src={clouds} />
          <Picture src={cake} />
          <Picture src={lake} />
        </TakenAway>
      );
    case 'author':
      return (
        <TakenAway icon={UserX}>
          <UserAvatar alt="" name="marta" size="lg" />
          <UserAvatar alt="" name="pablo" size="lg" />
          <UserAvatar alt="" name="sara" size="lg" />
        </TakenAway>
      );
    case 'words':
      return (['word_1', 'word_2'] as const).map((word) => (
        <span
          key={word}
          data-m="word"
          className="inline-flex h-11 items-center gap-2 rounded-full border border-white/10 bg-white/5 px-4 text-sm font-semibold text-white"
        >
          {t(`landing.controls.${word}`)}
          <X size={16} className="text-white/60" />
        </span>
      ));
    case 'following':
      return (
        <span className="grid grid-cols-2 rounded-full border border-white/12 bg-black/75 p-1 text-sm font-bold">
          <span className="inline-flex h-11 items-center justify-center px-5 text-white/60">
            {t('feed.for_you')}
          </span>
          <span className="relative inline-flex h-11 items-center justify-center px-5 text-white">
            <span
              data-m="tab"
              className="absolute inset-0 rounded-full border border-white/20 bg-white/15"
            />
            {t('feed.following')}
          </span>
        </span>
      );
  }
}

// Each control is seen being used when it is reached: a picture taken away, a
// word silenced, the tab changed.
function useThem(motion: Motion, root: HTMLElement) {
  const cards = [...root.querySelectorAll('li')];
  revealOnScroll(motion, cards);
  for (const card of cards) {
    const use = motion.gsap.timeline({
      scrollTrigger: { trigger: card, start: 'top 65%', once: true },
      defaults: { duration: 0.5, ease: 'back.out(2)' },
    });
    const each = (name: string) => card.querySelectorAll(`[data-m=${name}]`);
    if (each('gone').length) {
      use
        .from(each('gone'), { opacity: 1, filter: 'grayscale(0)' }, 0.4)
        .from(each('mark'), { scale: 0, autoAlpha: 0 }, 0.4);
    }
    if (each('word').length) {
      use.from(each('word'), { scale: 0.6, autoAlpha: 0, stagger: 0.18 }, 0.3);
    }
    if (each('tab').length) {
      use.from(each('tab'), { xPercent: -100, ease: 'power3.inOut' }, 0.4);
    }
  }
}

/** What someone can do when a reason does not convince them. */
export function LandingControls() {
  const { t } = useTranslation();
  const root = useRef<HTMLElement>(null);
  useMotion(root, useThem);

  return (
    <section ref={root} className="px-6 py-16 text-center sm:py-24">
      <h2 className={SECTION_TITLE}>{t('landing.controls.title')}</h2>
      <p className="mx-auto mt-3 max-w-md text-balance text-base leading-relaxed text-white/60 sm:text-lg">
        {t('landing.controls.subtitle')}
      </p>
      <ul className="mx-auto mt-10 grid w-76 max-w-full gap-4 sm:w-fit sm:grid-cols-[17rem_17rem] xl:grid-cols-[repeat(4,17rem)]">
        {CONTROLS.map((key) => (
          <li key={key} className="app-card rounded-2xl p-6">
            <div
              aria-hidden
              className="flex h-24 items-center justify-center gap-3"
            >
              <ControlPicture control={key} />
            </div>
            <h3 className={`mt-4 ${ITEM_TITLE}`}>
              {t(`landing.controls.items.${key}.name`)}
            </h3>
            <p className="mt-1.5 text-balance text-base leading-relaxed text-white/60">
              {t(`landing.controls.items.${key}.desc`)}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
