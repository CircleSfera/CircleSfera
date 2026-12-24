import { useTranslation } from 'react-i18next';

const PROMISES = ['reach', 'appeal', 'leave'] as const;

/** What anyone can hold CircleSfera to, in large words. */
export function LandingPrinciples() {
  const { t } = useTranslation();

  return (
    <section className="border-y border-white/10 bg-surface-elevated px-6 py-16 text-center sm:py-24">
      <h2 className="mx-auto max-w-6xl text-4xl font-black leading-[1.04] tracking-tight text-white sm:text-5xl">
        {t('landing.promises.title')}
      </h2>
      <ul className="mx-auto mt-10 grid max-w-6xl gap-10 lg:grid-cols-3 lg:gap-12">
        {PROMISES.map((key) => (
          <li key={key}>
            <h3 className="text-balance text-2xl font-bold leading-tight tracking-tight text-white">
              {t(`landing.promises.${key}.title`)}
            </h3>
            <p className="mx-auto mt-3 max-w-xs text-balance text-base leading-relaxed text-white/60">
              {t(`landing.promises.${key}.desc`)}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
