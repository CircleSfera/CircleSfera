import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import { FEATURE_KEYS } from './features';
import { LandingApp } from './LandingApp';
import { LandingScreen } from './LandingScreen';

const view = vi.hoisted(() => ({ wide: false }));
vi.mock('../../hooks/useWideScreen', () => ({
  useWideScreen: () => view.wide,
}));
// What moves is tried apart; here, what is drawn without it.
vi.mock('gsap', () => {
  throw new Error('not loaded');
});

type Report = (
  entries: Partial<IntersectionObserverEntry>[],
  observer?: unknown,
) => void;
let watched: { element: Element; report: Report }[] = [];
// Everything but the parts, which are told one by one, comes into sight.
const comeNear = () =>
  act(() => {
    for (const { element, report } of [...watched])
      if (!element.hasAttribute('data-part'))
        report([{ isIntersecting: true, target: element }]);
  });

describe('the parts of the app on the front page', () => {
  beforeEach(() => {
    watched = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        report: Report;
        constructor(report: Report) {
          this.report = (entries) => report(entries, this);
        }
        observe(element: Element) {
          watched.push({ element, report: this.report });
        }
        disconnect() {}
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('gives each part its own phone on a phone', () => {
    view.wide = false;
    const { container } = renderWithProviders(<LandingApp />);
    expect(container.querySelectorAll('.landing-phone')).toHaveLength(5);
    expect(screen.getAllByRole('link')).toHaveLength(5);

    // Nothing is drawn in them until they are about to be seen.
    const drawn = () =>
      container.querySelectorAll('.landing-phone-screen > *').length;
    expect(drawn()).toBe(0);
    comeNear();
    expect(drawn()).toBe(5);
  });

  it('changes the screen of its one phone with the part being read', () => {
    view.wide = true;
    const { container } = renderWithProviders(<LandingApp />);
    expect(container.querySelectorAll('.landing-phone')).toHaveLength(1);
    comeNear();
    const layers = [
      ...container.querySelectorAll('.landing-phone-screen > div'),
    ];
    const shown = () =>
      layers.findIndex((layer) => !layer.classList.contains('invisible'));
    expect(shown()).toBe(0);

    const live = watched.find(
      ({ element }) => element.getAttribute('data-part') === 'live',
    );
    act(() => live?.report([{ isIntersecting: true, target: live.element }]));
    expect(FEATURE_KEYS[shown()]).toBe('live');
  });

  it.each(FEATURE_KEYS)(
    'draws the screen of %s as a picture, with nothing to press',
    (feature) => {
      const { container } = renderWithProviders(
        <LandingScreen feature={feature} />,
      );
      comeNear();
      const phone = container.querySelector<HTMLElement>('.landing-phone');
      expect(phone?.querySelector('.landing-phone-screen > *')).not.toBeNull();
      expect(phone).toHaveAttribute('aria-hidden');
      expect(phone).not.toHaveTextContent(/landing\.|creator\.|nav\./);
      expect(
        phone?.querySelectorAll('a, button, input, [tabindex]'),
      ).toHaveLength(0);
    },
  );
});
