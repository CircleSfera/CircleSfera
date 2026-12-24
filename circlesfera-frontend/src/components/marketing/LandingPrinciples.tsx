import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { IconTile } from '../ui/IconTile';
import { MarketingCTA } from './MarketingCTA';
import { PRINCIPLE_ICONS } from './principles';
import { ITEM_TITLE, SECTION_TITLE } from './titles';
import { type Motion, revealOnScroll, useMotion } from './useMotion';

const PROMISES = [
  { key: 'reach', icon: PRINCIPLE_ICONS.no_suppression },
  { key: 'appeal', icon: PRINCIPLE_ICONS.moderation },
  { key: 'leave', icon: PRINCIPLE_ICONS.data },
] as const;

const reveal = (motion: Motion, root: HTMLElement) =>
  revealOnScroll(motion, [...root.querySelectorAll('li')]);

/** What anyone can hold CircleSfera to, and the way to all of it. */
export function LandingPrinciples() {
  const { t } = useTranslation();
  const root = useRef<HTMLElement>(null);
  useMotion(root, reveal);

  return (
    <section
      ref={root}
      className="mx-auto grid w-full max-w-6xl justify-items-center gap-x-24 gap-y-8 px-6 py-16 sm:py-24 lg:grid-cols-[20rem_32rem] lg:grid-rows-[auto_1fr] lg:justify-center lg:justify-items-start"
    >
      <h2 className={`text-center lg:text-left ${SECTION_TITLE}`}>
        {t('landing.promises.title')}
      </h2>
      <ul className="max-w-xl divide-y divide-white/10 lg:col-start-2 lg:row-span-2 lg:row-start-1">
        {PROMISES.map(({ key, icon }) => (
          <li
            key={key}
            className="flex gap-4 py-7 first:pt-0 last:pb-0 sm:gap-6"
          >
            <IconTile icon={icon} />
            <div className="min-w-0">
              <h3 className={ITEM_TITLE}>
                {t(`landing.promises.${key}.title`)}
              </h3>
              <p className="mt-1.5 text-base leading-relaxed text-white/60">
                {t(`landing.promises.${key}.desc`)}
              </p>
            </div>
          </li>
        ))}
      </ul>
      <MarketingCTA to="/principles" variant="secondary">
        {t('landing.promises.all')}
      </MarketingCTA>
    </section>
  );
}
