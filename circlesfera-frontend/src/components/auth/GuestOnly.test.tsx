import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { useAuthStore } from '../../stores/authStore';
import { renderWithProviders } from '../../test/test-utils';
import { MarketingPage } from '../marketing';
import GuestOnly from './GuestOnly';

function open() {
  render(
    <MemoryRouter initialEntries={['/features']}>
      <Routes>
        <Route path="/" element={<p>the app</p>} />
        <Route
          path="/features"
          element={
            <GuestOnly>
              <p>what CircleSfera is</p>
            </GuestOnly>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe('The presentation of CircleSfera', () => {
  afterEach(() => useAuthStore.setState({ isAuthenticated: false }));

  it('is shown to whoever has no session', () => {
    useAuthStore.setState({ isAuthenticated: false });
    open();
    expect(screen.getByText('what CircleSfera is')).toBeInTheDocument();
  });

  it('takes someone signed in to the app', () => {
    useAuthStore.setState({ isAuthenticated: true });
    open();
    expect(screen.getByText('the app')).toBeInTheDocument();
  });

  it('leaves its bar and its foot out of the pages the app also opens', () => {
    useAuthStore.setState({ isAuthenticated: true });
    renderWithProviders(<MarketingPage>help</MarketingPage>);
    expect(screen.getByText('help')).toBeInTheDocument();
    expect(screen.queryByRole('contentinfo')).toBeNull();
    expect(screen.queryByRole('banner')).toBeNull();
  });
});
