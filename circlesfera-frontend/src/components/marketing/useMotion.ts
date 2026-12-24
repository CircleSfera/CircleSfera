import { type RefObject, useEffect, useRef, useState } from 'react';

type Gsap = typeof import('gsap').gsap;
type ScrollTrigger = typeof import('gsap/ScrollTrigger').ScrollTrigger;

export interface Motion {
  gsap: Gsap;
  ScrollTrigger: ScrollTrigger;
}

let loading: Promise<Motion> | undefined;

function loadMotion(): Promise<Motion> {
  loading ??= Promise.all([import('gsap'), import('gsap/ScrollTrigger')]).then(
    ([{ gsap }, { ScrollTrigger }]) => {
      gsap.registerPlugin(ScrollTrigger);
      return { gsap, ScrollTrigger };
    },
  );
  return loading;
}

const wantsStillness = () =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Moves what is inside `scope` with GSAP. The library is asked for once the
 * page has loaded, so it never delays it, and every page reads the same
 * without it: with less motion asked for, or if it cannot be loaded, things
 * stay where they are drawn. `build` must be a function that does not change
 * between renders. Nothing is prepared until `wanted`.
 */
export function useMotion(
  scope: RefObject<HTMLElement | null>,
  build: (motion: Motion, root: HTMLElement) => void,
  wanted = true,
) {
  useEffect(() => {
    if (!wanted || wantsStillness()) return;
    let context: ReturnType<Gsap['context']> | undefined;
    let gone = false;

    const start = async () => {
      try {
        const motion = await loadMotion();
        const root = scope.current;
        if (gone || !root) return;
        context = motion.gsap.context(() => build(motion, root), root);
      } catch {
        loading = undefined;
      }
    };
    if (document.readyState === 'complete') void start();
    else window.addEventListener('load', start, { once: true });

    return () => {
      gone = true;
      window.removeEventListener('load', start);
      context?.revert();
    };
  }, [scope, build, wanted]);
}

/** Whether most of an element is on the screen. */
export function useOnScreen(ref: RefObject<HTMLElement | null>): boolean {
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new IntersectionObserver(
      ([entry]) => setOnScreen(entry.isIntersecting),
      { threshold: 0.6 },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [ref]);
  return onScreen;
}

/**
 * A scene that repeats while it is being looked at and waits while it is not.
 * `build` adds the steps of the scene to the timeline it is given. It is
 * prepared the first time it is looked at; until then the screen is as it is
 * drawn, with everything in place.
 */
export function useScene(
  scope: RefObject<HTMLElement | null>,
  playing: boolean,
  build: (timeline: gsap.core.Timeline, root: HTMLElement, gsap: Gsap) => void,
) {
  const timeline = useRef<gsap.core.Timeline | null>(null);
  const isPlaying = useRef(playing);
  const [reached, setReached] = useState(playing);
  if (playing && !reached) setReached(true);

  const prepare = useRef(({ gsap }: Motion, root: HTMLElement) => {
    const scene = gsap.timeline({ paused: true, repeat: -1, repeatDelay: 1 });
    build(scene, root, gsap);
    timeline.current = scene;
    if (isPlaying.current) scene.play();
  });
  useMotion(scope, prepare.current, reached);

  useEffect(() => {
    isPlaying.current = playing;
    if (playing) timeline.current?.play();
    else timeline.current?.pause();
  }, [playing]);
}

/**
 * Brings each element in as it is reached. What is already on the screen is
 * left as it is, so nothing that is being read disappears and comes back.
 */
export function revealOnScroll({ gsap }: Motion, elements: Element[]) {
  const below = elements.filter(
    (element) => element.getBoundingClientRect().top > window.innerHeight,
  );
  for (const element of below) {
    gsap.from(element, {
      autoAlpha: 0,
      y: 32,
      duration: 0.7,
      ease: 'power3.out',
      scrollTrigger: { trigger: element, start: 'top 88%', once: true },
    });
  }
}
