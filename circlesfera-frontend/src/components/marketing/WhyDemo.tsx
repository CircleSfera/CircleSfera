import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PostWhyReason } from '../../services/posts.service';
import { WhyReasons } from '../post/WhyReasons';
import { Button } from '../ui';
import { BUTTON_FIT } from '../ui/buttonWidth';
import { LandingPhone } from './LandingPhone';
import { HOME_POSTS, PhoneHome } from './screens/PhoneHome';
import { type Motion, useMotion, wantsStillness } from './useMotion';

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
    <div
      ref={root}
      className="mx-auto flex w-full max-w-md flex-col items-center gap-5"
    >
      <div className="relative w-76 max-w-full">
        <LandingPhone>
          <PhoneHome shown={shown} glides />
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

      <Button
        variant="secondary"
        className={BUTTON_FIT}
        onClick={() => setShown((shown + 1) % HOME_POSTS.length)}
      >
        <ChevronDown size={20} aria-hidden />
        {t('landing.why.next')}
      </Button>
    </div>
  );
}
