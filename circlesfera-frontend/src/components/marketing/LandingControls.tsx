import { useTranslation } from 'react-i18next';

const CONTROLS = ['not_interested', 'author', 'words', 'following'] as const;

/** What someone can do when a reason does not convince them. */
export function LandingControls() {
  const { t } = useTranslation();

  return (
    <section className="px-6 py-16 sm:py-24">
      <div className="mx-auto grid max-w-6xl gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:gap-16">
        <div>
          <h2 className="max-w-md text-4xl font-black leading-[1.04] tracking-tight text-white sm:text-5xl">
            {t('landing.controls.title')}
          </h2>
          <p className="mt-4 max-w-md text-base leading-relaxed text-white/60 sm:text-lg">
            {t('landing.controls.subtitle')}
          </p>
        </div>
        <dl className="divide-y divide-white/10 border-y border-white/10">
          {CONTROLS.map((key) => (
            <div
              key={key}
              className="grid gap-1 py-5 sm:grid-cols-[13rem_1fr] sm:gap-6"
            >
              <dt className="text-lg font-bold tracking-tight text-white">
                {t(`landing.controls.items.${key}.name`)}
              </dt>
              <dd className="text-base leading-relaxed text-white/60">
                {t(`landing.controls.items.${key}.desc`)}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
