import {
  type RefObject,
  startTransition,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useMotionPause } from './MotionToggle';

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

const LESS_MOTION = '(prefers-reduced-motion: reduce)';

/** Whether less motion is asked for on the device, now. */
export const wantsStillness = () => window.matchMedia(LESS_MOTION).matches;

function whenStillnessChanges(tell: () => void) {
  const asked = window.matchMedia(LESS_MOTION);
  asked.addEventListener('change', tell);
  return () => asked.removeEventListener('change', tell);
}

const pageLoaded = () =>
  new Promise<void>((resolve) => {
    if (document.readyState === 'complete') resolve();
    else window.addEventListener('load', () => resolve(), { once: true });
  });

let moved: Promise<void> | undefined;

/** The first time the page is scrolled, pressed or typed on. */
function firstMove(): Promise<void> {
  moved ??= new Promise((resolve) => {
    if (window.scrollY > 0) {
      resolve();
      return;
    }
    const heard = new AbortController();
    for (const type of ['scroll', 'pointerdown', 'keydown'])
      window.addEventListener(
        type,
        () => {
          heard.abort();
          resolve();
        },
        { signal: heard.signal, passive: true },
      );
  });
  return moved;
}

/**
 * Moves what is inside `scope` with GSAP. The library is asked for once the
 * page has loaded and someone moves in it, or as soon as it has loaded if it
 * is wanted `atOnce`, so it never delays it. Every page reads the same
 * without it: with less motion asked for, or if it cannot be loaded, things
 * stay where they are drawn. `build` must be a function that does not change
 * between renders. Nothing is prepared until `wanted`.
 */
export function useMotion(
  scope: RefObject<HTMLElement | null>,
  build: (motion: Motion, root: HTMLElement) => void,
  wanted = true,
  atOnce = false,
) {
  // It may be asked for while things move: they stop where they are drawn.
  const still = useSyncExternalStore(whenStillnessChanges, wantsStillness);
  useEffect(() => {
    if (!wanted || still) return;
    let context: ReturnType<Gsap['context']> | undefined;
    let gone = false;

    const start = async () => {
      try {
        await pageLoaded();
        if (!atOnce) await firstMove();
        if (gone) return;
        const motion = await loadMotion();
        // Each one is prepared in a turn of its own, so that together they
        // do not hold the page.
        await new Promise((resolve) => setTimeout(resolve));
        const root = scope.current;
        if (gone || !root) return;
        context = motion.gsap.context(() => build(motion, root), root);
      } catch {
        loading = undefined;
      }
    };
    void start();

    return () => {
      gone = true;
      context?.revert();
    };
  }, [scope, build, wanted, atOnce, still]);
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

let lastTurn: Promise<void> = Promise.resolve();

/** Waits for the page to have nothing else to do, one after another. */
function myTurn(): Promise<void> {
  lastTurn = lastTurn.then(
    () =>
      new Promise((resolve) => {
        // Not every browser says when it is idle.
        if (window.requestIdleCallback)
          window.requestIdleCallback(() => resolve(), { timeout: 200 });
        else setTimeout(resolve);
      }),
  );
  return lastTurn;
}

/**
 * Whether an element has come within a screen of being seen. Those that come
 * at once are told in turn, so that what is drawn for each does not hold the
 * page together with the rest.
 */
export function useNear(ref: RefObject<HTMLElement | null>): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    let gone = false;
    const observer = new IntersectionObserver(
      ([entry], self) => {
        if (!entry.isIntersecting) return;
        self.disconnect();
        void myTurn().then(() => {
          if (!gone) startTransition(() => setNear(true));
        });
      },
      { rootMargin: '100%' },
    );
    observer.observe(ref.current);
    return () => {
      gone = true;
      observer.disconnect();
    };
  }, [ref]);
  return near;
}

/**
 * A scene that repeats while it is being looked at and waits while it is not.
 * `build` adds the steps of the scene to the timeline it is given. It is
 * prepared the first time it is looked at; until then the screen is as it is
 * drawn, with everything in place.
 */
export function useScene(
  scope: RefObject<HTMLElement | null>,
  shown: boolean,
  build: (timeline: gsap.core.Timeline, root: HTMLElement, gsap: Gsap) => void,
) {
  const paused = useMotionPause((state) => state.paused);
  const playing = shown && !paused;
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
  useMotion(scope, prepare.current, reached, true);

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
