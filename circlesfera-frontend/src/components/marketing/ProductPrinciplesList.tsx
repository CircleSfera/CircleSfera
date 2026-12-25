import { useTranslation } from 'react-i18next';
import { IconTile } from '../ui/IconTile';
import { PRINCIPLE_ICONS, PRINCIPLES } from './principles';
import { ITEM_TITLE } from './titles';

/** What CircleSfera holds to, each with the place of the app that shows it. */
export function ProductPrinciplesList() {
  const { t } = useTranslation();

  return (
    <ul className="mx-auto max-w-xl divide-y divide-white/10">
      {PRINCIPLES.map((key) => (
        <li key={key} className="flex gap-4 py-8 first:pt-0 last:pb-0 sm:gap-6">
          <IconTile icon={PRINCIPLE_ICONS[key]} />
          <div className="min-w-0">
            <h2 className={ITEM_TITLE}>
              {t(`landing.principles.items.${key}.title`)}
            </h2>
            <p className="mt-2 text-base leading-relaxed text-white/80">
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
