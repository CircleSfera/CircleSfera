import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import toast from 'react-hot-toast';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AppToaster,
  ERROR_NOTICE_MS,
  NOTICE_MS,
  SWIPE_CLOSE_PX,
} from './AppToaster';
import { noticePlace } from './noticePlace';

vi.mock('./noticePlace', () => ({ noticePlace: vi.fn() }));
const placed = vi.mocked(noticePlace);

describe('AppToaster', () => {
  beforeEach(() => {
    placed.mockReset().mockReturnValue({ edge: 'bottom', offset: null });
  });

  afterEach(() => {
    vi.useRealTimers();
    act(() => toast.remove());
  });

  // Where the library puts the notices, from how it lays them out.
  const placeOf = (container: HTMLElement) => {
    const box = container.querySelector('.app-toaster') as HTMLElement;
    const notice = box.firstElementChild as HTMLElement;
    return {
      edge: notice.style.bottom === '0px' ? 'bottom' : 'top',
      side: notice.style.justifyContent,
      from: box.style.bottom,
    };
  };

  it('shows a notice as a pill at the bottom centre, in the dark surface of the product', async () => {
    const { container } = render(<AppToaster />);
    act(() => {
      toast.success('Saved');
    });

    const text = await screen.findByText('Saved');
    const pill = container.querySelector('.app-toast') as HTMLElement;
    expect(pill).toContainElement(text);
    expect(pill.style.background).toContain('--surface-raised');
    expect(pill.style.borderRadius).toBe('9999px');
    expect(placeOf(container)).toEqual({
      edge: 'bottom',
      side: 'center',
      from: 'var(--app-toaster-bottom)',
    });
  });

  it('stands above what is at the bottom, and follows it while on screen', () => {
    vi.useFakeTimers();
    placed.mockReturnValue({ edge: 'bottom', offset: 76 });
    const { container } = render(<AppToaster />);
    act(() => {
      toast.success('Saved');
    });
    expect(placeOf(container)).toMatchObject({ edge: 'bottom', from: '76px' });

    // The keyboard opens.
    placed.mockReturnValue({ edge: 'bottom', offset: 312 });
    act(() => vi.advanceTimersByTime(400));
    expect(placeOf(container)).toMatchObject({ edge: 'bottom', from: '312px' });
  });

  it('goes to the top with no room at the bottom, and stays there until the next one', () => {
    vi.useFakeTimers();
    placed.mockReturnValue({ edge: 'top', offset: null });
    const { container } = render(<AppToaster />);
    act(() => {
      toast.error('Could not save');
    });
    expect(placeOf(container)).toMatchObject({ edge: 'top', side: 'center' });

    placed.mockReturnValue({ edge: 'bottom', offset: null });
    act(() => vi.advanceTimersByTime(400));
    expect(placeOf(container).edge).toBe('top');
    act(() => {
      toast.success('Saved');
    });
    expect(placeOf(container).edge).toBe('bottom');
  });

  it('shows one at a time: a new one replaces the last', async () => {
    render(<AppToaster />);
    act(() => {
      for (const text of ['one', 'two', 'three']) toast(text);
    });
    await waitFor(() => expect(screen.queryByText('two')).toBeNull());
    expect(screen.queryByText('one')).toBeNull();
    expect(screen.getByText('three')).toBeInTheDocument();
    expect(document.querySelectorAll('.app-toast')).toHaveLength(1);
  });

  it('keeps a notice three seconds and an error five, the error announced at once', async () => {
    vi.useFakeTimers();
    render(<AppToaster />);
    act(() => {
      toast.success('Saved');
    });
    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(screen.getByRole('status')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(NOTICE_MS + 100));
    act(() => vi.advanceTimersByTime(1500));
    expect(screen.queryByText('Saved')).toBeNull();

    act(() => {
      toast.error('Could not save');
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save');
    act(() => vi.advanceTimersByTime(NOTICE_MS + 100));
    expect(screen.getByText('Could not save')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(ERROR_NOTICE_MS));
    act(() => vi.advanceTimersByTime(1500));
    expect(screen.queryByText('Could not save')).toBeNull();
  });

  it('closes with a tap, or a swipe down, but not a small drag or one up', async () => {
    vi.useFakeTimers();
    render(<AppToaster />);
    act(() => {
      toast('Tap me');
    });
    fireEvent.click(screen.getByText('Tap me'));
    act(() => vi.advanceTimersByTime(1500));
    expect(screen.queryByText('Tap me')).toBeNull();

    act(() => {
      toast('Swipe me');
    });
    const body = screen.getByText('Swipe me').parentElement as HTMLElement;
    fireEvent.pointerDown(body, { clientY: 100 });
    fireEvent.pointerUp(body, { clientY: 100 + SWIPE_CLOSE_PX / 2 });
    fireEvent.pointerDown(body, { clientY: 100 });
    fireEvent.pointerUp(body, { clientY: 100 - SWIPE_CLOSE_PX - 1 });
    act(() => vi.advanceTimersByTime(1500));
    expect(screen.getByText('Swipe me')).toBeInTheDocument();
    fireEvent.pointerDown(body, { clientY: 100 });
    fireEvent.pointerUp(body, { clientY: 100 + SWIPE_CLOSE_PX + 1 });
    act(() => vi.advanceTimersByTime(1500));
    expect(screen.queryByText('Swipe me')).toBeNull();
  });

  it('closes with a swipe up when it is at the top', () => {
    vi.useFakeTimers();
    placed.mockReturnValue({ edge: 'top', offset: null });
    render(<AppToaster />);
    act(() => {
      toast('Swipe me');
    });
    const body = screen.getByText('Swipe me').parentElement as HTMLElement;
    fireEvent.pointerDown(body, { clientY: 100 });
    fireEvent.pointerUp(body, { clientY: 100 - SWIPE_CLOSE_PX - 1 });
    act(() => vi.advanceTimersByTime(1500));
    expect(screen.queryByText('Swipe me')).toBeNull();
  });
});
