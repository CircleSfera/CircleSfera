import { useTranslation } from 'react-i18next';

const PROMISES = ['no_suppression', 'moderation', 'data'] as const;

/** What anyone can hold CircleSfera to, in large words. */
export function LandingPrinciples() {
  const { t } = useTranslation();

  return (
    <section className="border-y border-white/10 bg-surface-elevated px-6 py-16 sm:py-24">
      <ul className="mx-auto grid max-w-6xl gap-12 lg:grid-cols-3 lg:gap-12">
        {PROMISES.map((key) => (
          <li key={key}>
            <h3 className="text-2xl font-black leading-tight tracking-tight text-white sm:text-3xl">
              {t(`landing.principles.items.${key}.title`)}
            </h3>
            <p className="mt-3 max-w-md text-base leading-relaxed text-white/60">
              {t(`landing.principles.items.${key}.desc`)}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
