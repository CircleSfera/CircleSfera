import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import { FeaturePhones } from './FeaturePhones';
import { FEATURE_KEYS } from './features';
import { LandingScreen } from './LandingScreen';

// What moves is tried apart; here, what is drawn without it.
vi.mock('gsap', () => {
  throw new Error('not loaded');
});

type Report = (
  entries: Partial<IntersectionObserverEntry>[],
  observer?: unknown,
) => void;
let watched: { element: Element; report: Report }[] = [];
// Everything comes into sight.
const comeNear = () =>
  act(() => {
    for (const { element, report } of [...watched])
      report([{ isIntersecting: true, target: element }]);
  });

describe('the parts of the app side by side', () => {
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

  it('gives each part its own phone, drawn when about to be seen', async () => {
    const { container } = renderWithProviders(<FeaturePhones />);
    expect(container.querySelectorAll('.landing-phone')).toHaveLength(5);
    expect(screen.getAllByRole('link')).toHaveLength(5);

    const drawn = () =>
      container.querySelectorAll('.landing-phone-screen > *').length;
    expect(drawn()).toBe(0);
    comeNear();
    // One after another, not all at once.
    expect(drawn()).toBeLessThan(5);
    await waitFor(() => expect(drawn()).toBe(5));
  });

  it('shows only the parts asked for', () => {
    renderWithProviders(<FeaturePhones parts={['live', 'direct']} />);
    expect(
      screen.getAllByRole('link').map((link) => link.getAttribute('href')),
    ).toEqual(['/features/live', '/features/direct']);
  });

  it('marks which of them are in sight as they are passed', () => {
    const { container } = renderWithProviders(<FeaturePhones />);
    const list = screen.getByRole('list');
    const marked = () =>
      [...container.querySelectorAll('[aria-hidden] > .h-1\\.5')].map((dot) =>
        dot.classList.contains('bg-white'),
      );
    expect(marked()).toEqual([true, false, false, false, false]);

    // Each takes the width of the screen, and the second has been reached.
    vi.spyOn(list, 'clientWidth', 'get').mockReturnValue(390);
    [...list.children].forEach((part, index) => {
      vi.spyOn(part, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(index * 414 - 414, 0, 390, 700),
      );
    });
    list.scrollLeft = 414;
    fireEvent.scroll(list);
    expect(marked()).toEqual([false, true, false, false, false]);
  });

  it.each(FEATURE_KEYS)(
    'draws the screen of %s as a picture, with nothing to press',
    async (feature) => {
      const { container } = renderWithProviders(
        <LandingScreen feature={feature} />,
      );
      comeNear();
      const phone = container.querySelector<HTMLElement>('.landing-phone');
      await waitFor(() =>
        expect(
          phone?.querySelector('.landing-phone-screen > *'),
        ).not.toBeNull(),
      );
      expect(phone).toHaveAttribute('aria-hidden');
      expect(phone).not.toHaveTextContent(/landing\.|creator\.|nav\./);
      expect(
        phone?.querySelectorAll('a, button, input, [tabindex]'),
      ).toHaveLength(0);
    },
  );
});
