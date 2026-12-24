import { useTranslation } from 'react-i18next';

export const PRINCIPLES = [
  'control',
  'transparency',
  'no_suppression',
  'moderation',
  'data',
] as const;

/** What CircleSfera holds to, each with the place of the app that shows it. */
export function ProductPrinciplesList() {
  const { t } = useTranslation();

  return (
    <ul className="divide-y divide-white/10 border-y border-white/10">
      {PRINCIPLES.map((key) => (
        <li
          key={key}
          className="grid gap-3 py-8 sm:py-10 lg:grid-cols-2 lg:gap-16"
        >
          <h2 className="text-balance text-3xl font-black leading-[1.08] tracking-tight text-white sm:text-4xl">
            {t(`landing.principles.items.${key}.title`)}
          </h2>
          <div>
            <p className="max-w-lg text-base leading-relaxed text-white/80 sm:text-lg">
              {t(`landing.principles.items.${key}.desc`)}
            </p>
            <p className="mt-3 text-sm leading-relaxed text-white/60">
              {t('landing.principles.where')}{' '}
              <span className="font-semibold text-white">
                {t(`landing.principles.items.${key}.where`)}
              </span>
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}
