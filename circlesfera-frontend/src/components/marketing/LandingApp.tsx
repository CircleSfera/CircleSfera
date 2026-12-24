import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { AppCapture } from './AppCapture';
import { FEATURE_KEYS, FEATURE_SCREENS } from './FeatureShowcase';

/**
 * Everything the app has, seen at once: one real screen per part, each
 * leading to its page. On a phone they are passed with the finger; from
 * desktop width the five stand side by side.
 */
export function LandingApp() {
  const { t } = useTranslation();

  return (
    <section className="py-16 sm:py-24 lg:px-6">
      <div className="mx-auto max-w-6xl px-6 lg:px-0">
        <h2 className="max-w-2xl text-4xl font-black leading-[1.04] tracking-tight text-white sm:text-5xl">
          {t('landing.features.title')}
        </h2>
      </div>
      <ul className="mx-auto mt-10 flex max-w-6xl snap-x snap-mandatory gap-4 overflow-x-auto scroll-px-6 px-6 pb-2 no-scrollbar lg:px-0 lg:grid lg:grid-cols-5 lg:gap-5 lg:overflow-visible">
        {FEATURE_KEYS.map((key) => (
          <li key={key} className="w-60 shrink-0 snap-start lg:w-auto">
            <Link
              to={`/features/${key}`}
              className="group block rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60"
            >
              <div className="overflow-hidden rounded-2xl border border-white/10 bg-black transition-colors group-hover:border-white/30">
                <AppCapture screen={FEATURE_SCREENS[key]} />
              </div>
              <h3 className="mt-4 text-lg font-bold tracking-tight text-white">
                {t(`landing.chapters.items.${key}.title`)}
              </h3>
              <p className="mt-1 text-sm leading-relaxed text-white/60">
                {t(`landing.chapters.items.${key}.desc`)}
              </p>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
