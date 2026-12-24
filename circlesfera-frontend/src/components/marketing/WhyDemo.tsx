import {
  Bookmark,
  ChevronDown,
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
import { Button } from '../ui';
import { BUTTON_FIT } from '../ui/buttonWidth';

type Example = {
  picture: string;
  username: string;
  name: string;
  hours: number;
  promoted?: boolean;
  // The name of a reason the app really gives, and what it fills it with.
  reasons: (tags: string[]) => PostWhyReason[];
};

// One feed, as in the app: what is paid for comes among the rest, labelled.
const FEED: Example[] = [
  {
    picture: sunset,
    username: 'marta',
    name: 'Marta',
    hours: 2,
    reasons: () => [{ code: 'following', username: 'marta' }, { code: 'new' }],
  },
  {
    picture: coffee,
    username: 'cafe.norte',
    name: 'Café Norte',
    hours: 1,
    promoted: true,
    reasons: () => [
      { code: 'promoted', username: 'cafe.norte', countries: ['ES'] },
    ],
  },
  {
    picture: aurora,
    username: 'sara',
    name: 'Sara',
    hours: 5,
    reasons: (tags) => [
      { code: 'liked_similar_tags', tags },
      { code: 'popular' },
    ],
  },
];

/**
 * The promise of CircleSfera, shown: a feed that moves on one post at a time
 * and what the app answers when someone asks why they see each one. The
 * answers are the ones of the app itself (WhyReasons), so they cannot say
 * what it does not.
 */
export function WhyDemo() {
  const { t } = useTranslation();
  const [shown, setShown] = useState(0);
  // The feed goes round: the first post shows again under the last one.
  const posts = [...FEED, FEED[0]];

  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center gap-5 sm:items-end">
      <div className="relative w-76 max-w-full sm:w-full">
        {/* As tall as one post and the top of the next one. */}
        <div className="glass-panel-post relative h-127 overflow-hidden rounded-2xl mask-b-from-90% sm:ml-auto sm:h-138 sm:w-76">
          <ol
            className="transition-transform duration-500 ease-out motion-reduce:transition-none"
            style={{
              transform: `translateY(-${(shown / posts.length) * 100}%)`,
            }}
          >
            {posts.map((post, index) => (
              <FeedPost
                // The same post is twice in the list, in fixed places.
                key={`${post.username}-${index === FEED.length ? 'again' : 'first'}`}
                post={post}
                current={index === shown}
              />
            ))}
          </ol>
        </div>

        <div
          aria-live="polite"
          className="absolute inset-x-4 bottom-22 z-10 rounded-2xl border border-white/10 bg-surface-raised p-4 text-left text-sm leading-relaxed text-white/80 shadow-2xl shadow-black/60 sm:inset-x-auto sm:bottom-32 sm:left-0 sm:w-68"
        >
          <p className="mb-3 text-base font-bold tracking-tight text-white">
            {t('post.why_seeing.title')}
          </p>
          <WhyReasons
            reasons={FEED[shown].reasons([
              t('landing.why.tag_1'),
              t('landing.why.tag_2'),
            ])}
          />
        </div>
      </div>

      <div className="flex justify-center sm:w-76">
        <Button
          variant="secondary"
          className={BUTTON_FIT}
          onClick={() => setShown((shown + 1) % FEED.length)}
        >
          <ChevronDown size={20} aria-hidden />
          {t('landing.why.next')}
        </Button>
      </div>
    </div>
  );
}

function FeedPost({ post, current }: { post: Example; current: boolean }) {
  const { t } = useTranslation();
  return (
    <li aria-hidden={!current} className="border-b border-white/10">
      <div className="flex items-center gap-2.5 px-3 py-2 text-left">
        <UserAvatar alt="" name={post.username} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold leading-tight text-white">
            {post.name}
          </p>
          <p className="mt-0.5 truncate text-xs text-white/60">
            <span>@{post.username}</span> · {post.hours}h
            {post.promoted && (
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
      <img
        src={post.picture}
        alt=""
        className="aspect-4/5 w-full object-cover"
      />
      <div
        aria-hidden
        className="hidden items-center gap-5 px-4 py-3 text-white/80 sm:flex"
      >
        <Heart size={22} />
        <MessageCircle size={22} />
        <Send size={22} />
        <Bookmark size={22} className="ml-auto" />
      </div>
    </li>
  );
}
