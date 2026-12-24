import { useTranslation } from 'react-i18next';

const CONTROLS = ['not_interested', 'author', 'words', 'following'] as const;

/** What someone can do when a reason does not convince them. */
export function LandingControls() {
  const { t } = useTranslation();

  return (
    <section className="px-6 py-16 sm:py-24">
      <div className="mx-auto max-w-4xl text-center">
        <div>
          <h2 className="text-balance text-4xl font-black leading-[1.04] tracking-tight text-white sm:text-5xl">
            {t('landing.controls.title')}
          </h2>
          <p className="mx-auto mt-4 max-w-md text-balance text-base leading-relaxed text-white/60 sm:text-lg">
            {t('landing.controls.subtitle')}
          </p>
        </div>
        <dl className="mx-auto mt-12 grid max-w-3xl gap-x-16 gap-y-10 sm:grid-cols-2">
          {CONTROLS.map((key) => (
            <div key={key}>
              <dt className="text-lg font-bold tracking-tight text-white">
                {t(`landing.controls.items.${key}.name`)}
              </dt>
              <dd className="mt-1 text-balance text-base leading-relaxed text-white/60">
                {t(`landing.controls.items.${key}.desc`)}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
