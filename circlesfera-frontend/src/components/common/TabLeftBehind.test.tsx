import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reloadAsNewProfile } from '../../hooks/useProfileSwitch';
import { leaveSignedOut, useAuthStore } from '../../stores/authStore';
import { useTabLeftBehind } from '../../utils/sharedSession';
import TabLeftBehind from './TabLeftBehind';

vi.mock('../../hooks/useProfileSwitch', () => ({
  reloadAsNewProfile: vi.fn(),
}));
vi.mock('../../stores/authStore', async (original) => ({
  ...(await original<typeof import('../../stores/authStore')>()),
  leaveSignedOut: vi.fn(),
}));

const set = (now: { username: string | null } | null) =>
  act(() => useTabLeftBehind.setState({ now }));

describe('TabLeftBehind', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ profile: { id: 'p1', username: 'ana' } as never });
    useTabLeftBehind.setState({ now: null });
  });

  it('covers the tab until it starts over, or the Profile is switched back', () => {
    render(<TabLeftBehind />);
    expect(screen.queryByRole('dialog')).toBeNull();

    set({ username: 'luna' });
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('@luna');
    expect(dialog).toHaveTextContent('@ana');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button'));
    expect(reloadAsNewProfile).toHaveBeenCalledOnce();

    set(null);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('goes to sign in when the session was closed in another tab', () => {
    render(<TabLeftBehind />);
    set({ username: null });
    fireEvent.click(screen.getByRole('button'));
    expect(leaveSignedOut).toHaveBeenCalledOnce();
    expect(reloadAsNewProfile).not.toHaveBeenCalled();
  });
});
