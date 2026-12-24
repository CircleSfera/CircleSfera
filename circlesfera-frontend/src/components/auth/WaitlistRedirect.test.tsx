import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { useAuthStore } from '../../stores/authStore';
import WaitlistRedirect from './WaitlistRedirect';

function Address() {
  const { pathname, search } = useLocation();
  return <p data-testid="address">{`${pathname}${search}`}</p>;
}

function open(address: string) {
  render(
    <MemoryRouter initialEntries={[address]}>
      <Routes>
        <Route path="/waitlist" element={<WaitlistRedirect />} />
        <Route path="*" element={<Address />} />
      </Routes>
    </MemoryRouter>,
  );
  return screen.getByTestId('address').textContent;
}

describe('The old address of the Waitlist', () => {
  afterEach(() => useAuthStore.setState({ isAuthenticated: false }));

  it('is the front page, which keeps where to return to', () => {
    useAuthStore.setState({ isAuthenticated: false });
    expect(open('/waitlist?next=%2Fp%2F1')).toBe('/?next=%2Fp%2F1');
  });

  it('is the front page alone when there is nowhere to return to', () => {
    useAuthStore.setState({ isAuthenticated: false });
    expect(open('/waitlist')).toBe('/');
  });

  it('takes someone signed in to where they were going', () => {
    useAuthStore.setState({ isAuthenticated: true });
    expect(open('/waitlist?next=%2Fp%2F1')).toBe('/p/1');
  });

  it('never leaves the site', () => {
    useAuthStore.setState({ isAuthenticated: true });
    expect(open('/waitlist?next=%2F%2Fevil.example')).toBe('/');
  });
});
