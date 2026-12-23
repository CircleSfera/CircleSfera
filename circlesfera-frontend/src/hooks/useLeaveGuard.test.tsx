import { act, fireEvent, renderHook, screen } from '@testing-library/react';
import { Link, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../test/test-utils';
import { leaveScreen, useLeaveGuard, useUnloadGuard } from './useLeaveGuard';

const ask = vi.fn();

function Screen({ active }: { active: boolean }) {
  useLeaveGuard(active, ask);
  const { pathname, search } = useLocation();
  return (
    <>
      <p data-testid="at">{pathname + search}</p>
      <Link to="/explore?q=sea">
        <span>explore</span>
      </Link>
      <a href="https://example.com/">elsewhere</a>
      <a href="#main">lower on this screen</a>
    </>
  );
}

const show = (active = true) => renderWithProviders(<Screen active={active} />);
const at = () => screen.getByTestId('at').textContent;

it('asks before the page is closed or loaded again, only while it is active', () => {
  const closes = () =>
    window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  const { rerender } = renderHook(({ active }) => useUnloadGuard(active), {
    initialProps: { active: true },
  });
  expect(closes()).toBe(false);
  rerender({ active: false });
  expect(closes()).toBe(true);
});

it('asks before the page is closed when there is something to lose at that moment', () => {
  const closes = () =>
    window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  let drawn = false;
  const { unmount } = renderHook(() => useUnloadGuard(() => drawn));
  expect(closes()).toBe(true);
  // Drawn on a canvas, which the screen is not told of.
  drawn = true;
  expect(closes()).toBe(false);
  unmount();
  expect(closes()).toBe(true);
});

describe('useLeaveGuard', () => {
  beforeEach(() => vi.clearAllMocks());

  it('asks when a link of the app is followed, and goes there once told to', () => {
    show();
    fireEvent.click(screen.getByText('explore'));
    expect(at()).toBe('/');
    expect(ask).toHaveBeenCalledTimes(1);

    act(() => ask.mock.calls[0][0]());
    expect(at()).toBe('/explore?q=sea');
  });

  it('lets links through that do not leave the screen', () => {
    // The test page does not follow links; it only must not ask.
    const stay = (event: MouseEvent) => event.preventDefault();
    show();
    document.addEventListener('click', stay);
    fireEvent.click(screen.getByText('explore'), { ctrlKey: true });
    fireEvent.click(screen.getByText('elsewhere'));
    fireEvent.click(screen.getByText('lower on this screen'));
    document.removeEventListener('click', stay);
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks for what leaves without a link too, only while it is active', () => {
    const leave = vi.fn();
    const { rerender } = show();
    leaveScreen(leave);
    expect(leave).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledTimes(1);

    rerender(<Screen active={false} />);
    leaveScreen(leave);
    expect(leave).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('explore'));
    expect(at()).toBe('/explore?q=sea');
  });
});
