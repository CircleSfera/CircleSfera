import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { AppCapture } from './AppCapture';
import { FEATURE_ICONS, FEATURE_KEYS, FEATURE_SCREENS } from './features';
import { SECTION_TITLE } from './titles';

/**
 * Everything the app has, seen at once: one real screen per part, each
 * leading to its page. On a phone they are passed with the finger; from
 * desktop width the five stand side by side.
 */
export function LandingApp() {
  const { t } = useTranslation();

  return (
    <section className="py-14 sm:py-20 lg:px-6">
      <div className="mx-auto max-w-6xl px-6 lg:px-0">
        <h2 className={`text-center ${SECTION_TITLE}`}>
          {t('landing.app.title')}
        </h2>
      </div>
      <ul className="mx-auto mt-10 flex max-w-6xl snap-x snap-mandatory gap-4 overflow-x-auto scroll-px-6 px-6 pb-2 no-scrollbar lg:px-0 lg:grid lg:grid-cols-5 lg:gap-5 lg:overflow-visible">
        {FEATURE_KEYS.map((key) => {
          const FeatureIcon = FEATURE_ICONS[key];
          return (
            <li key={key} className="w-60 shrink-0 snap-start lg:w-auto">
              <Link
                to={`/features/${key}`}
                className="group block rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60"
              >
                <div className="overflow-hidden rounded-2xl border border-white/10 bg-black transition-colors group-hover:border-white/30">
                  <AppCapture screen={FEATURE_SCREENS[key]} />
                </div>
                <h3 className="mt-4 flex items-center gap-2 text-base font-bold tracking-tight text-white">
                  <FeatureIcon
                    size={18}
                    className="shrink-0 text-brand-primary-text"
                    aria-hidden
                  />
                  {t(`landing.chapters.items.${key}.title`)}
                </h3>
                <p className="mt-1 text-sm leading-relaxed text-white/60">
                  {t(`landing.app.items.${key}`)}
                </p>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
