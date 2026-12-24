import { clsx } from 'clsx';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import aurora from '../../assets/marketing/scenes/aurora.svg';
import coffee from '../../assets/marketing/scenes/coffee.svg';
import sunset from '../../assets/marketing/scenes/sunset.svg';
import type { PostWhyReason } from '../../services/posts.service';
import { WhyReasons } from '../post/WhyReasons';

type Example = {
  key: 'friend' | 'discovery' | 'promotion';
  picture: string;
  username: string;
  // The name of a reason the app really gives, and what it fills it with.
  reasons: (tags: string[]) => PostWhyReason[];
};

const EXAMPLES: Example[] = [
  {
    key: 'friend',
    picture: sunset,
    username: 'marta',
    reasons: () => [{ code: 'following', username: 'marta' }, { code: 'new' }],
  },
  {
    key: 'discovery',
    picture: aurora,
    username: 'sara',
    reasons: (tags) => [
      { code: 'liked_similar_tags', tags },
      { code: 'popular' },
    ],
  },
  {
    key: 'promotion',
    picture: coffee,
    username: 'cafe.norte',
    reasons: () => [
      { code: 'promoted', username: 'cafe.norte', countries: ['ES'] },
    ],
  },
];

/**
 * The promise of CircleSfera, shown: three example posts and what the app
 * answers when someone asks why they see each one. The answers are the ones
 * of the app itself (WhyReasons), so they cannot say what it does not.
 */
export function WhyDemo() {
  const { t } = useTranslation();
  const [shown, setShown] = useState<Example['key']>('friend');
  const example = EXAMPLES.find(({ key }) => key === shown) ?? EXAMPLES[0];

  return (
    <div className="mx-auto w-full max-w-md">
      <fieldset className="mb-4 flex justify-center gap-2">
        <legend className="sr-only">{t('landing.why.pick')}</legend>
        {EXAMPLES.map(({ key }) => (
          <button
            key={key}
            type="button"
            aria-pressed={key === shown}
            onClick={() => setShown(key)}
            className={clsx(
              'h-11 whitespace-nowrap rounded-full px-3.5 text-sm font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60',
              key === shown
                ? 'bg-white text-black'
                : 'text-white/80 hover:bg-white/10 hover:text-white',
            )}
          >
            {t(`landing.why.examples.${key}`)}
          </button>
        ))}
      </fieldset>

      {/* As tall with the longest answer as with the shortest, so nothing
          below moves when another example is picked. */}
      <div className="mx-auto min-h-132 w-76 max-w-full sm:min-h-148 sm:w-88">
        <div className="relative aspect-4/5 overflow-hidden rounded-2xl border border-white/10">
          {EXAMPLES.map(({ key, picture }) => (
            <img
              key={key}
              src={picture}
              alt=""
              className={clsx(
                'absolute inset-0 h-full w-full object-cover transition-opacity duration-500 motion-reduce:transition-none',
                key === shown ? 'opacity-100' : 'opacity-0',
              )}
            />
          ))}
          <p className="absolute left-4 top-4 rounded-full bg-black/60 px-3 py-1.5 text-sm font-semibold text-white backdrop-blur-xl">
            @{example.username}
          </p>
        </div>

        <div
          aria-live="polite"
          className="relative z-10 mx-4 -mt-24 rounded-2xl border border-white/10 bg-surface-raised p-4 text-left text-sm leading-relaxed text-white/80 shadow-2xl shadow-black/60 sm:p-5"
        >
          <p className="mb-3 text-lg font-bold tracking-tight text-white">
            {t('post.why_seeing.title')}
          </p>
          <WhyReasons
            reasons={example.reasons([
              t('landing.why.tag_1'),
              t('landing.why.tag_2'),
            ])}
          />
        </div>
      </div>
    </div>
  );
}
