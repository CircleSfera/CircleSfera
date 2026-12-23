import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { StrictMode, useEffect, useState } from 'react';
import {
  BrowserRouter,
  Link,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { goBack, goForward, historyAtRest } from '../test/history';
import {
  HistoryPlace,
  passOldGuards,
  stepOffBackGuard,
  useBackGuard,
} from './useBackGuard';

// What a test started for the whole page, stopped with it.
let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
});

const onBack = vi.fn();
const visits = vi.fn();

function Editor() {
  useBackGuard(onBack);
  return <p>editor</p>;
}

const onPanelBack = vi.fn();
function Panel() {
  useBackGuard(onPanelBack);
  return <p>panel</p>;
}

function Create() {
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState(false);
  const navigate = useNavigate();
  const { key } = useLocation();
  // The router telling of another visit is what starts a screen over.
  useEffect(() => {
    visits(key);
  }, [key]);
  return (
    <>
      <button type="button" onClick={() => setOpen((o) => !o)}>
        toggle
      </button>
      <Link to="/elsewhere">leave</Link>
      <button type="button" onClick={() => setPanel((o) => !o)}>
        panel toggle
      </button>
      <button
        type="button"
        onClick={() =>
          void stepOffBackGuard().then(() => navigate('/elsewhere'))
        }
      >
        leave on purpose
      </button>
      {open ? <Editor /> : null}
      {panel ? <Panel /> : null}
    </>
  );
}

const show = () =>
  render(
    <StrictMode>
      <BrowserRouter useTransitions={false}>
        <HistoryPlace />
        <Routes>
          <Route path="/home" element={<Link to="/create">create</Link>} />
          <Route path="/create" element={<Create />} />
          <Route path="/elsewhere" element={<p>elsewhere</p>} />
        </Routes>
      </BrowserRouter>
    </StrictMode>,
  );

/** The guard goes a moment after its screen does. */
const settle = () => act(historyAtRest);
const back = goBack;

describe('useBackGuard', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    window.history.pushState(null, '', '/home');
    show();
    fireEvent.click(screen.getByText('create'));
    await settle();
  });

  it('runs its own answer to back, every time, and the screen stays as it was', async () => {
    fireEvent.click(screen.getByText('toggle'));
    visits.mockClear();

    await back();
    await back();

    expect(onBack).toHaveBeenCalledTimes(2);
    expect(screen.getByText('editor')).toBeInTheDocument();
    expect(visits).not.toHaveBeenCalled();
  });

  // A browser goes past an entry that added another with no tap on it.
  it('answers one back after another without adding to the history', async () => {
    fireEvent.click(screen.getByText('toggle'));
    const push = vi.spyOn(window.history, 'pushState');
    await back();
    await back();
    expect(onBack).toHaveBeenCalledTimes(2);
    expect(window.history.state?.backGuard).toBe(true);
    expect(push).not.toHaveBeenCalled();
    push.mockRestore();
  });

  it('answers too when the guard is no longer in the history', async () => {
    fireEvent.click(screen.getByText('toggle'));
    const forward = vi
      .spyOn(window.history, 'forward')
      .mockImplementation(() => {});
    await back();
    await vi.waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
    expect(window.history.state?.backGuard).toBe(true);
    forward.mockRestore();
  });

  it('leaves on purpose from the answer to a back, with no step behind', async () => {
    onBack.mockImplementationOnce(() =>
      fireEvent.click(screen.getByText('leave on purpose')),
    );
    fireEvent.click(screen.getByText('toggle'));
    await back();
    await vi.waitFor(() => expect(window.location.pathname).toBe('/elsewhere'));
    await settle();
    await back();
    await settle();
    expect(window.location.pathname).toBe('/create');
    await back();
    expect(window.location.pathname).toBe('/home');
  });

  it('lets one back leave once what it guarded is closed', async () => {
    fireEvent.click(screen.getByText('toggle'));
    fireEvent.click(screen.getByText('toggle'));
    await settle();
    expect(onBack).not.toHaveBeenCalled();

    await back();

    expect(window.location.pathname).toBe('/home');
    expect(onBack).not.toHaveBeenCalled();
  });

  it('answers with the last one opened, and then with the one under it', async () => {
    fireEvent.click(screen.getByText('toggle'));
    fireEvent.click(screen.getByText('panel toggle'));
    await back();
    expect(onPanelBack).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('panel toggle'));
    await back();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('leaves no step behind when the screen is left on purpose', async () => {
    fireEvent.click(screen.getByText('toggle'));
    fireEvent.click(screen.getByText('leave on purpose'));
    await settle();
    expect(screen.getByText('elsewhere')).toBeInTheDocument();
    expect(onBack).not.toHaveBeenCalled();

    // One back is the screen, and another is where it was opened from.
    await back();
    expect(window.location.pathname).toBe('/create');
    await back();
    expect(window.location.pathname).toBe('/home');
  });

  // The page starts again knowing nothing, with its history as it was.
  it('leaves with the first back after the page was loaded again on the guard', async () => {
    cleanup();
    window.history.pushState({ key: 'home' }, '', '/home');
    window.history.pushState({ key: 'create' }, '', '/create');
    window.history.pushState({ key: 'create', backGuard: true }, '', '/create');

    stop = passOldGuards();
    show();
    await settle();
    expect(window.location.pathname).toBe('/create');

    await back();
    expect(window.location.pathname).toBe('/home');
  });

  it('goes past a guard left behind by a screen the person went on from', async () => {
    stop = passOldGuards();
    fireEvent.click(screen.getByText('toggle'));
    fireEvent.click(screen.getByText('leave'));
    await settle();
    expect(window.location.pathname).toBe('/elsewhere');

    // One back is the screen, and another is where it was opened from.
    await back();
    await settle();
    expect(window.location.pathname).toBe('/create');
    await back();
    expect(window.location.pathname).toBe('/home');
  });

  it('goes past it forward too, and back off it when there is nothing after', async () => {
    stop = passOldGuards();
    fireEvent.click(screen.getByText('toggle'));
    fireEvent.click(screen.getByText('leave'));
    await settle();
    await back();
    await settle();
    expect(window.location.pathname).toBe('/create');

    await goForward();
    await vi.waitFor(() => expect(window.location.pathname).toBe('/elsewhere'));
    expect(screen.getByText('elsewhere')).toBeInTheDocument();

    // A panel closed leaves its guard as the last step.
    await back();
    await settle();
    fireEvent.click(screen.getByText('toggle'));
    fireEvent.click(screen.getByText('toggle'));
    await settle();
    await goForward();
    await settle();
    expect(window.location.pathname).toBe('/create');
    await back();
    expect(window.location.pathname).toBe('/home');
  });

  it('does nothing more once it is stopped', async () => {
    stop = passOldGuards();
    // An old guard come upon going forward, with nothing after it.
    const { state } = window.history;
    window.history.pushState(
      { ...state, idx: state.idx + 1, backGuard: true },
      '',
    );
    const comeUpon = () =>
      window.dispatchEvent(
        new PopStateEvent('popstate', { state: window.history.state }),
      );
    const later = () => new Promise((resolve) => setTimeout(resolve, 300));

    comeUpon();
    stop();
    await later();
    expect(window.history.state.backGuard).toBe(true);
    comeUpon();
    await later();
    expect(window.history.state.backGuard).toBe(true);

    await back();
  });

  it('does not take the person back from a screen they went on to', async () => {
    fireEvent.click(screen.getByText('toggle'));
    fireEvent.click(screen.getByText('leave'));
    await settle();

    expect(screen.getByText('elsewhere')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/elsewhere');
  });
});
