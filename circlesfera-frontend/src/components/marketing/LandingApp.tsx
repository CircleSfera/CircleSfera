import { ArrowRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useWideScreen } from '../../hooks/useWideScreen';
import { IconTile } from '../ui/IconTile';
import { FEATURE_ICONS, FEATURE_KEYS, type FeatureKey } from './features';
import { LandingPhone } from './LandingPhone';
import { LandingScreen, SCREENS } from './LandingScreen';
import { MotionToggle } from './MotionToggle';
import { ITEM_TITLE, SECTION_TITLE } from './titles';
import { type Motion, useMotion, useNear, useOnScreen } from './useMotion';

/**
 * Everything the app has, seen in use. On a desktop one phone stays in place
 * and changes screen as each part is read; on a phone the parts are passed
 * with the finger, each with its own.
 */
export function LandingApp() {
  const { t } = useTranslation();
  const wide = useWideScreen();

  return (
    <section className="py-14 sm:py-20">
      <h2 className={`px-6 text-center ${SECTION_TITLE}`}>
        {t('landing.app.title')}
      </h2>
      {wide ? (
        <PartsBesideOnePhone />
      ) : (
        <>
          <PartsToPass />
          <MotionToggle className="mt-4 flex justify-center" />
        </>
      )}
    </section>
  );
}

function PartsToPass() {
  const { t } = useTranslation();
  return (
    // The margin at each end leaves the first and the last phone in the
    // middle of the screen, with a little of the next one in sight.
    <ul className="mt-8 flex snap-x snap-mandatory gap-5 overflow-x-auto px-[calc(50%-8rem)] pb-2 no-scrollbar">
      {FEATURE_KEYS.map((key) => (
        <li key={key} className="w-64 shrink-0 snap-center">
          <Link
            to={`/features/${key}`}
            className="block rounded-2xl text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60"
          >
            <LandingScreen feature={key} />
            <h3 className={`mt-6 ${ITEM_TITLE}`}>
              {t(`landing.chapters.items.${key}.title`)}
            </h3>
            <p className="mt-1.5 text-balance text-base leading-relaxed text-white/60">
              {t(`landing.app.items.${key}`)}
            </p>
          </Link>
        </li>
      ))}
    </ul>
  );
}

// The phone turns a little from one side to the other as the parts go by, and
// the line beside them fills with how far one has got.
function followScroll({ gsap }: Motion, root: HTMLElement) {
  const scrollTrigger = {
    trigger: root,
    start: 'top center',
    end: 'bottom center',
    scrub: 0.6,
  };
  gsap.fromTo(
    '[data-m=turn]',
    { rotationY: -16, rotationX: 5, transformPerspective: 1400 },
    { rotationY: 16, rotationX: -5, ease: 'none', scrollTrigger },
  );
  gsap.fromTo(
    '[data-m=progress]',
    { scaleY: 0 },
    { scaleY: 1, ease: 'none', scrollTrigger },
  );
}

function PartsBesideOnePhone() {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const phone = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState<FeatureKey>(FEATURE_KEYS[0]);
  const seen = useOnScreen(phone);
  const near = useNear(root);
  useMotion(root, followScroll);

  // The part being read is the one that crosses the middle of the screen.
  useEffect(() => {
    if (!list.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { isIntersecting, target } of entries) {
          const part = (target as HTMLElement).dataset.part as FeatureKey;
          if (isIntersecting) setCurrent(part);
        }
      },
      { rootMargin: '-50% 0px -50% 0px' },
    );
    for (const part of list.current.children) observer.observe(part);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={root}
      className="mx-auto mt-6 grid w-fit max-w-full grid-cols-[minmax(0,24rem)_18rem] gap-14 px-6 lg:gap-28"
    >
      <div className="relative pl-10">
        <span className="absolute inset-y-[25vh] left-0 w-0.5 overflow-hidden rounded-full bg-white/10">
          <span
            data-m="progress"
            className="block h-full origin-top scale-y-0 bg-linear-to-b from-brand-secondary to-brand-primary"
          />
        </span>
        <ul ref={list} className="py-[calc((36dvh-3.25rem)/2)]">
          {FEATURE_KEYS.map((key) => (
            <li
              key={key}
              data-part={key}
              className={`flex min-h-[64dvh] flex-col items-start justify-center transition-opacity duration-500 ${key === current ? '' : 'opacity-60'}`}
            >
              <IconTile icon={FEATURE_ICONS[key]} />
              <h3 className={`mt-5 ${SECTION_TITLE}`}>
                {t(`landing.chapters.items.${key}.title`)}
              </h3>
              <p className="mt-3 text-lg leading-relaxed text-balance text-white/80">
                {t(`landing.app.items.${key}`)}
              </p>
              <Link
                to={`/features/${key}`}
                aria-label={`${t('landing.chapters.learn_more')}: ${t(`landing.chapters.items.${key}.title`)}`}
                className="mt-3 inline-flex min-h-11 items-center gap-2 text-base font-bold text-white underline-offset-4 transition-colors hover:text-brand-primary-text hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60"
              >
                {t('landing.chapters.learn_more')}
                <ArrowRight size={18} aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      </div>

      <div>
        <div className="sticky top-13 flex h-[calc(100dvh-3.25rem)] items-center">
          <div ref={phone} className="w-full">
            <div data-m="turn">
              <LandingPhone>
                {(near ? FEATURE_KEYS : []).map((key) => {
                  const Screen = SCREENS[key];
                  const shown = key === current;
                  return (
                    <div
                      key={key}
                      className={`absolute inset-0 transition-[opacity,transform,visibility] duration-500 ease-out ${shown ? 'z-10' : 'invisible translate-y-[6%] opacity-0'}`}
                    >
                      <Screen playing={shown && seen} />
                    </div>
                  );
                })}
              </LandingPhone>
            </div>
          </div>
          {/* Under the phone where there is no room beside it. */}
          <MotionToggle className="absolute bottom-2 left-1/2 z-20 -translate-x-1/2 lg:bottom-auto lg:left-full lg:ml-4 lg:translate-x-0" />
        </div>
      </div>
    </div>
  );
}
