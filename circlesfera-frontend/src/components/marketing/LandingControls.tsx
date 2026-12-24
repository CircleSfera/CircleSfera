import { EyeOff, UserX, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import aurora from '../../assets/marketing/scenes/aurora.svg';
import coffee from '../../assets/marketing/scenes/coffee.svg';
import sunset from '../../assets/marketing/scenes/sunset.svg';
import UserAvatar from '../UserAvatar';
import { ITEM_TITLE, SECTION_TITLE } from './titles';

const CONTROLS = ['not_interested', 'author', 'words', 'following'] as const;

/** Three things in a row, the one in the middle taken away. */
function TakenAway({
  icon: Icon,
  children,
}: {
  icon: typeof EyeOff;
  children: [ReactNode, ReactNode, ReactNode];
}) {
  const [before, gone, after] = children;
  return (
    <>
      {before}
      <span className="relative">
        <span className="block opacity-25 grayscale">{gone}</span>
        <span className="absolute inset-0 flex items-center justify-center text-white">
          <Icon size={22} strokeWidth={2} />
        </span>
      </span>
      {after}
    </>
  );
}

function Picture({ src }: { src: string }) {
  return (
    <img
      src={src}
      alt=""
      className="h-20 w-16 rounded-xl border border-white/10 object-cover"
    />
  );
}

/** What each control does, drawn with the pieces of the app itself. */
function ControlPicture({ control }: { control: (typeof CONTROLS)[number] }) {
  const { t } = useTranslation();
  switch (control) {
    case 'not_interested':
      return (
        <TakenAway icon={EyeOff}>
          <Picture src={sunset} />
          <Picture src={coffee} />
          <Picture src={aurora} />
        </TakenAway>
      );
    case 'author':
      return (
        <TakenAway icon={UserX}>
          <UserAvatar alt="" name="marta" size="lg" />
          <UserAvatar alt="" name="pablo" size="lg" />
          <UserAvatar alt="" name="sara" size="lg" />
        </TakenAway>
      );
    case 'words':
      return (['word_1', 'word_2'] as const).map((word) => (
        <span
          key={word}
          className="inline-flex h-11 items-center gap-2 rounded-full border border-white/10 bg-white/5 px-4 text-sm font-semibold text-white"
        >
          {t(`landing.controls.${word}`)}
          <X size={16} className="text-white/60" />
        </span>
      ));
    case 'following':
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-black/75 p-1 text-sm font-bold">
          <span className="inline-flex h-11 items-center px-5 text-white/60">
            {t('feed.for_you')}
          </span>
          <span className="inline-flex h-11 items-center rounded-full border border-white/20 bg-white/15 px-5 text-white">
            {t('feed.following')}
          </span>
        </span>
      );
  }
}

/** What someone can do when a reason does not convince them. */
export function LandingControls() {
  const { t } = useTranslation();

  return (
    <section className="px-6 py-14 text-center sm:py-20">
      <h2 className={SECTION_TITLE}>{t('landing.controls.title')}</h2>
      <p className="mx-auto mt-3 max-w-md text-balance text-base leading-relaxed text-white/60 sm:text-lg">
        {t('landing.controls.subtitle')}
      </p>
      <ul className="mx-auto mt-10 grid w-76 max-w-full gap-4 sm:w-fit sm:grid-cols-[19rem_19rem] sm:gap-5">
        {CONTROLS.map((key) => (
          <li key={key} className="app-card rounded-2xl p-6">
            <div
              aria-hidden
              className="flex h-24 items-center justify-center gap-3"
            >
              <ControlPicture control={key} />
            </div>
            <h3 className={`mt-4 ${ITEM_TITLE}`}>
              {t(`landing.controls.items.${key}.name`)}
            </h3>
            <p className="mt-1.5 text-balance text-base leading-relaxed text-white/60">
              {t(`landing.controls.items.${key}.desc`)}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
