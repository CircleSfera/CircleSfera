import { act } from '@testing-library/react';
import { expect, vi } from 'vitest';

// Added when a test is read, before any screen listens, so that it hears each
// step even when a screen keeps it from the rest.
let steps = 0;
window.addEventListener(
  'popstate',
  () => {
    steps += 1;
  },
  { capture: true },
);

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Goes back as the browser's button does, and waits until the step has been
 * taken and answered: how long it takes depends on how busy the computer is.
 */
export function goBack(): Promise<void> {
  return step(() => window.history.back());
}

/** The same with the browser's forward button. */
export function goForward(): Promise<void> {
  return step(() => window.history.forward());
}

async function step(take: () => void): Promise<void> {
  const from = steps;
  await act(async () => {
    take();
    await vi.waitFor(() => expect(steps).toBeGreaterThan(from));
    // A guard takes a step of its own to answer.
    let seen: number;
    do {
      seen = steps;
      await new Promise((resolve) => setTimeout(resolve, 10));
    } while (steps > seen);
  });
}

/**
 * Waits until the last screen has taken its guard off the history, which it
 * does a moment after it goes: the step back would be heard by the next test.
 */
export async function historyAtRest(): Promise<void> {
  await nextTask();
  await vi.waitFor(() =>
    expect(window.history.state?.backGuard).toBeUndefined(),
  );
}
