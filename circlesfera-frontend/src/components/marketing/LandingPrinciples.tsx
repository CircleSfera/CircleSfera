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
    <section ref={root} className="px-6 py-14 text-center sm:py-20">
      <h2 className={SECTION_TITLE}>{t('landing.promises.title')}</h2>
      <ul className="mx-auto mt-10 grid w-76 max-w-full gap-4 lg:w-fit lg:grid-cols-[19rem_19rem_19rem] lg:gap-5">
        {PROMISES.map(({ key, icon }) => (
          <li key={key} className="app-card rounded-2xl p-6">
            <IconTile icon={icon} />
            <h3 className={`mt-5 ${ITEM_TITLE}`}>
              {t(`landing.promises.${key}.title`)}
            </h3>
            <p className="mt-2 text-balance text-base leading-relaxed text-white/60">
              {t(`landing.promises.${key}.desc`)}
            </p>
          </li>
        ))}
      </ul>
      <div className="mt-8 flex justify-center">
        <MarketingCTA to="/principles" variant="secondary">
          {t('landing.promises.all')}
        </MarketingCTA>
      </div>
    </section>
  );
}
