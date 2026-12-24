import {
  Bookmark,
  ChevronDown,
  Heart,
  MessageCircle,
  MoreHorizontal,
  Send,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import aurora from '../../assets/marketing/scenes/aurora.svg';
import coffee from '../../assets/marketing/scenes/coffee.svg';
import sunset from '../../assets/marketing/scenes/sunset.svg';
import type { PostWhyReason } from '../../services/posts.service';
import { WhyReasons } from '../post/WhyReasons';
import UserAvatar from '../UserAvatar';
import { Button } from '../ui';
import { BrandName } from '../ui/BrandName';
import { BUTTON_FIT } from '../ui/buttonWidth';
import { LandingPhone, PhoneStatusBar } from './LandingPhone';
import { type Motion, useMotion } from './useMotion';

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

// The answer floats a little over the phone, and both part as the page goes
// up.
function float({ gsap }: Motion, root: HTMLElement) {
  gsap.to('[data-m=answer-float]', {
    y: -8,
    duration: 2.4,
    ease: 'sine.inOut',
    repeat: -1,
    yoyo: true,
  });
  gsap.to('[data-m=answer]', {
    y: -48,
    ease: 'none',
    scrollTrigger: {
      trigger: root,
      start: 'top top',
      end: 'bottom top',
      scrub: 0.6,
    },
  });
}

/**
 * The promise of CircleSfera, shown: a feed that moves on one post at a time
 * and what the app answers when someone asks why they see each one. The
 * answers are the ones of the app itself (WhyReasons), so they cannot say
 * what it does not.
 */
export function WhyDemo() {
  const { t } = useTranslation();
  const [shown, setShown] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const motion = useRef<Motion | null>(null);
  const prepare = useRef((loaded: Motion, scope: HTMLElement) => {
    motion.current = loaded;
    float(loaded, scope);
  });
  useMotion(root, prepare.current);

  // Each answer comes in reason by reason, after the first one.
  const first = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: it runs for each post shown.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const reasons = root.current?.querySelectorAll('[data-m=reasons] li');
    if (!motion.current || !reasons?.length) return;
    const entrance = motion.current.gsap.from(reasons, {
      autoAlpha: 0,
      y: 12,
      duration: 0.45,
      delay: 0.15,
      stagger: 0.1,
      ease: 'power3.out',
    });
    return () => {
      entrance.revert();
    };
  }, [shown]);
  // The feed goes round: the first post shows again under the last one.
  const posts = [...FEED, FEED[0]];

  return (
    <div
      ref={root}
      className="mx-auto flex w-full max-w-md flex-col items-center gap-5 sm:items-end"
    >
      <div className="relative w-70 max-w-full sm:w-full">
        {/* Drawn at its real size: this one is there to be read. */}
        <LandingPhone measure={280} className="sm:ml-auto sm:w-70">
          <div className="absolute inset-x-0 top-0 z-10 bg-surface-base">
            <PhoneStatusBar />
            <div className="flex h-11 items-center px-4">
              <BrandName />
            </div>
          </div>
          <ol
            className="pt-22 transition-transform duration-500 ease-out"
            style={{
              transform: `translateY(calc(-${shown} * var(--spacing) * 110))`,
            }}
          >
            {posts.map((post, index) => (
              <FeedPost
                // The same post is twice in the list, in fixed places.
                key={`${post.username}-${index === FEED.length ? 'again' : 'first'}`}
                post={post}
              />
            ))}
          </ol>
        </LandingPhone>

        <div
          data-m="answer"
          className="absolute inset-x-5 bottom-24 z-10 sm:inset-x-auto sm:bottom-32 sm:left-0 sm:w-68"
        >
          <div
            data-m="answer-float"
            aria-live="polite"
            className="rounded-2xl border border-white/10 bg-surface-raised p-4 text-left text-sm leading-relaxed text-white/80 shadow-2xl shadow-black/60"
          >
            <p className="mb-3 text-base font-bold tracking-tight text-white">
              {t('post.why_seeing.title')}
            </p>
            <div data-m="reasons">
              <WhyReasons
                reasons={FEED[shown].reasons([
                  t('landing.why.tag_1'),
                  t('landing.why.tag_2'),
                ])}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="flex justify-center sm:w-70">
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

// Every post is as tall as the next, so the feed moves on by that much.
function FeedPost({ post }: { post: Example }) {
  const { t } = useTranslation();
  return (
    <li className="h-110 border-b border-white/10">
      <div className="flex items-center gap-2.5 px-3 py-2 text-left">
        <UserAvatar alt="" name={post.username} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold leading-tight text-white">
            {post.name}
          </p>
          <p className="mt-0.5 truncate text-xs text-white/60">
            <span>@{post.username}</span>
            {!post.promoted && ` · ${post.hours}h`}
            {post.promoted && (
              <span className="font-semibold text-brand-primary-text">
                {' '}
                · {t('post.header.promoted')}
              </span>
            )}
          </p>
        </div>
        <MoreHorizontal className="h-5 w-5 shrink-0 text-white/60" />
      </div>
      <img
        src={post.picture}
        alt=""
        className="aspect-4/5 w-full object-cover"
      />
      <div className="flex items-center gap-5 px-4 py-3 text-white/80">
        <Heart className="h-6 w-6" />
        <MessageCircle className="h-6 w-6" />
        <Send className="h-6 w-6" />
        <Bookmark className="ml-auto h-6 w-6" />
      </div>
    </li>
  );
}
