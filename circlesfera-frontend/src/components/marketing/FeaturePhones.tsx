import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { FEATURE_KEYS, type FeatureKey } from './features';
import { LandingScreen } from './LandingScreen';

// Where each part stands on a desktop: Home in the middle and the largest,
// the ones with a picture beside it.
const PLACES: Record<FeatureKey, string> = {
  direct: 'lg:order-1',
  frames: 'lg:order-2',
  feed: 'lg:order-3',
  live: 'lg:order-4',
  creator: 'lg:order-5',
};

/**
 * The parts of the app side by side, each a phone with its real screen that
 * leads to its page. On a phone they are passed with the finger, one at a
 * time and none cut by the edge. All five stand around Home; fewer of them, in
 * a row of the same size.
 */
export function FeaturePhones({
  parts = FEATURE_KEYS,
}: {
  parts?: readonly FeatureKey[];
}) {
  const { t } = useTranslation();
  const isAll = parts.length === FEATURE_KEYS.length;
  const list = useRef<HTMLUListElement>(null);
  // Which of them are in sight: from which one, and how many.
  const [seen, setSeen] = useState({ from: 0, count: 1 });
  const look = () => {
    const [one, next] = list.current?.children ?? [];
    if (!list.current || !one || !next) return;
    const step =
      next.getBoundingClientRect().left - one.getBoundingClientRect().left;
    if (step <= 0) return;
    const from = Math.round(list.current.scrollLeft / step);
    const count = Math.round(list.current.clientWidth / step);
    setSeen((before) =>
      before.from === from && before.count === count ? before : { from, count },
    );
  };
  // Told once the page is laid out, now and when its width changes: asked
  // before, the browser would have to lay it out in the middle of drawing it.
  const lookAgain = useRef(look);
  useEffect(() => {
    if (!list.current) return;
    const observer = new ResizeObserver(() => lookAgain.current());
    observer.observe(list.current);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      {/* One to each width of a phone and three to that of a tablet, with the
          next ones past the edge. The room above is for the light around each
          phone, which the row would cut. */}
      <ul
        ref={list}
        onScroll={look}
        className={`flex snap-x snap-mandatory -mt-8 gap-6 overflow-x-auto pb-2 pt-8 no-scrollbar sm:scroll-px-6 sm:px-6 lg:mx-auto lg:grid lg:grid-rows-[auto_auto] lg:mt-0 lg:gap-x-6 lg:gap-y-0 lg:pt-0 lg:overflow-visible lg:px-6 xl:px-0 ${
          isAll
            ? 'lg:max-w-6xl lg:grid-cols-[23fr_25fr_29fr_25fr_23fr]'
            : 'lg:max-w-4xl lg:grid-cols-4'
        }`}
      >
        {parts.map((key) => (
          <li
            key={key}
            className={`w-full shrink-0 snap-center sm:w-[calc((100%-3rem)/3)] sm:snap-start lg:row-span-2 lg:grid lg:w-auto lg:grid-rows-subgrid ${isAll ? PLACES[key] : ''}`}
          >
            <Link
              to={`/features/${key}`}
              className="group mx-auto block w-64 rounded-2xl text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60 sm:w-auto lg:row-span-2 lg:grid lg:grid-rows-subgrid"
            >
              <LandingScreen
                feature={key}
                className="transition-transform duration-500 ease-out motion-safe:group-hover:-translate-y-2 lg:self-center"
              />
              <span className="relative block pt-6">
                <span className="block text-xl font-bold tracking-tight text-white">
                  {t(`landing.chapters.items.${key}.title`)}
                </span>
                <span className="mt-1.5 block text-balance text-base leading-relaxed text-white/60 lg:text-sm">
                  {t(`landing.app.items.${key}`)}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <div className="mt-5 flex justify-center gap-1.5 lg:hidden" aria-hidden>
        {parts.map((key, index) => (
          <span
            key={key}
            className={`h-1.5 rounded-full transition-all duration-300 ${
              index >= seen.from && index < seen.from + seen.count
                ? 'w-5 bg-white'
                : 'w-1.5 bg-white/30'
            }`}
          />
        ))}
      </div>
    </>
  );
}
