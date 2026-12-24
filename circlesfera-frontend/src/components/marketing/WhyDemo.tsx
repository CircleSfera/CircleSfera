import { clsx } from 'clsx';
import {
  Bookmark,
  Heart,
  MessageCircle,
  MoreHorizontal,
  Send,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import aurora from '../../assets/marketing/scenes/aurora.svg';
import coffee from '../../assets/marketing/scenes/coffee.svg';
import sunset from '../../assets/marketing/scenes/sunset.svg';
import type { PostWhyReason } from '../../services/posts.service';
import { WhyReasons } from '../post/WhyReasons';
import UserAvatar from '../UserAvatar';
import { SegmentedControl } from '../ui/SegmentedControl';

type Example = {
  key: 'friend' | 'discovery' | 'promotion';
  picture: string;
  username: string;
  name: string;
  hours: number;
  // The name of a reason the app really gives, and what it fills it with.
  reasons: (tags: string[]) => PostWhyReason[];
};

const EXAMPLES: Example[] = [
  {
    key: 'friend',
    picture: sunset,
    username: 'marta',
    name: 'Marta',
    hours: 2,
    reasons: () => [{ code: 'following', username: 'marta' }, { code: 'new' }],
  },
  {
    key: 'discovery',
    picture: aurora,
    username: 'sara',
    name: 'Sara',
    hours: 5,
    reasons: (tags) => [
      { code: 'liked_similar_tags', tags },
      { code: 'popular' },
    ],
  },
  {
    key: 'promotion',
    picture: coffee,
    username: 'cafe.norte',
    name: 'Café Norte',
    hours: 1,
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
    <div className="mx-auto flex w-full max-w-md flex-col items-center gap-5">
      <SegmentedControl
        id="whyDemoPill"
        className="sm:self-end"
        label={t('landing.why.pick')}
        value={shown}
        onChange={setShown}
        items={EXAMPLES.map(({ key }) => ({
          value: key,
          label: t(`landing.why.examples.${key}`),
        }))}
      />

      {/* On a phone the answer is under the post, and the place of the
          longest one is kept, so nothing below moves when another example is
          picked. From desktop width it lies over the corner of the post. */}
      <div className="relative min-h-148 w-76 max-w-full sm:min-h-0 sm:w-full">
        <div className="glass-panel-post overflow-hidden rounded-2xl sm:ml-auto sm:w-76">
          <div className="flex items-center gap-2.5 px-3 py-2 text-left">
            <UserAvatar key={example.username} alt="" name={example.username} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-bold leading-tight text-white">
                {example.name}
              </p>
              <p className="mt-0.5 truncate text-xs text-white/60">
                <span>@{example.username}</span> · {example.hours}h
                {example.key === 'promotion' && (
                  <span className="font-semibold text-brand-primary-text">
                    {' '}
                    · {t('post.header.promoted')}
                  </span>
                )}
              </p>
            </div>
            <MoreHorizontal
              size={20}
              className="shrink-0 text-white/60"
              aria-hidden
            />
          </div>
          <div className="relative aspect-4/5">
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
          </div>
          <div
            aria-hidden
            className="hidden items-center gap-5 px-4 py-3 text-white/80 sm:flex"
          >
            <Heart size={22} />
            <MessageCircle size={22} />
            <Send size={22} />
            <Bookmark size={22} className="ml-auto" />
          </div>
        </div>

        <div
          aria-live="polite"
          className="relative z-10 mx-4 -mt-20 rounded-2xl border border-white/10 bg-surface-raised p-4 text-left text-sm leading-relaxed text-white/80 shadow-2xl shadow-black/60 sm:absolute sm:bottom-16 sm:left-0 sm:mx-0 sm:mt-0 sm:w-68"
        >
          <p className="mb-3 text-base font-bold tracking-tight text-white">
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
