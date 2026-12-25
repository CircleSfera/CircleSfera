import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PostWhyReason } from '../../services/posts.service';
import { WhyReasons } from '../post/WhyReasons';
import UserAvatar from '../UserAvatar';
import { LandingPhone } from './LandingPhone';
import { HOME_POSTS, PhoneHome } from './screens/PhoneHome';
import { SECTION_TITLE } from './titles';
import { type Motion, useMotion, useNear, wantsStillness } from './useMotion';

// Why each post is shown: the names of reasons the app really gives, and what
// it fills them with.
const REASONS: Record<
  (typeof HOME_POSTS)[number]['username'],
  (tags: string[]) => PostWhyReason[]
> = {
  marta: () => [{ code: 'following', username: 'marta' }, { code: 'new' }],
  norte: () => [{ code: 'promoted', username: 'norte', countries: ['ES'] }],
  sara: (tags) => [{ code: 'liked_similar_tags', tags }, { code: 'popular' }],
};

/**
 * The promise of CircleSfera, shown: pick a post of the feed and the app
 * answers why it is there. The answers are the ones of the app itself
 * (WhyReasons), so they cannot say what it does not.
 */
export function LandingWhy() {
  const { t } = useTranslation();
  const [shown, setShown] = useState(0);
  const root = useRef<HTMLElement>(null);
  const near = useNear(root);
  const motion = useRef<Motion | null>(null);
  const prepare = useRef((loaded: Motion) => {
    motion.current = loaded;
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
    if (!motion.current || wantsStillness() || !reasons?.length) return;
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

  return (
    <section
      ref={root}
      data-m="why"
      className="mx-auto grid w-full max-w-6xl justify-items-center gap-x-24 gap-y-8 px-6 py-16 sm:py-24 lg:grid-cols-[26rem_19rem] lg:grid-rows-[1fr_1fr] lg:justify-center lg:justify-items-start"
    >
      <div className="text-center lg:self-end lg:text-left">
        <h2 className={SECTION_TITLE}>{t('landing.why.title')}</h2>
        <p className="mt-3 max-w-md text-balance text-base leading-relaxed text-white/60 sm:text-lg">
          {t('landing.why.subtitle')}
        </p>
      </div>

      <div className="relative w-76 max-w-full lg:col-start-2 lg:row-span-2 lg:row-start-1">
        <LandingPhone>
          {near && <PhoneHome shown={shown} glides />}
        </LandingPhone>

        {/* Inside the picture of the post it is about, at its foot: the first
            one is lower, under the stories. */}
        <div
          data-m="answer"
          className={`absolute inset-x-7.5 z-10 transition-[bottom] duration-700 ease-out motion-reduce:transition-none ${shown === 0 ? 'bottom-18' : 'bottom-46'}`}
        >
          <div
            aria-live="polite"
            className="rounded-2xl border border-white/10 bg-surface-raised p-3 text-left text-sm leading-snug text-white/80 shadow-2xl shadow-black/60"
          >
            {/* The phone is a drawing: whose post it is has to be said. */}
            <p className="sr-only">
              {t('landing.why.post_by', {
                username: HOME_POSTS[shown].username,
              })}
            </p>
            <p className="mb-2 px-1 text-base font-bold tracking-tight text-white">
              {t('post.why_seeing.title')}
            </p>
            <div data-m="reasons">
              <WhyReasons
                reasons={REASONS[HOME_POSTS[shown].username]([
                  t('landing.why.tag_1'),
                  t('landing.why.tag_2'),
                ])}
              />
            </div>
          </div>
        </div>
      </div>

      <fieldset className="grid w-76 max-w-full content-start gap-2">
        <legend className="sr-only">{t('landing.why.subtitle')}</legend>
        {HOME_POSTS.map((post, index) => (
          <button
            key={post.username}
            type="button"
            aria-pressed={index === shown}
            onClick={() => setShown(index)}
            className={`flex min-h-16 items-center gap-3 rounded-2xl border px-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/60 ${
              index === shown
                ? 'border-white/12 bg-white/10'
                : 'border-transparent hover:bg-white/5'
            }`}
          >
            <UserAvatar alt="" name={post.username} />
            <span className="min-w-0">
              <span className="block text-base font-bold tracking-tight text-white">
                {post.name}
              </span>
              <span className="block text-sm text-white/60">
                {t(`landing.why.posts.${post.username}`)}
              </span>
            </span>
          </button>
        ))}
      </fieldset>
    </section>
  );
}
