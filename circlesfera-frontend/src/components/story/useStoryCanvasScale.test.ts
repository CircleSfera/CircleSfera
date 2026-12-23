import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useStoryCanvasScale } from './useStoryCanvasScale';

it('is how large the canvas shows against its size at rest, at once when a panel opens or closes', () => {
  const canvas = document.createElement('div');
  let width = 390;
  Object.defineProperty(canvas, 'clientWidth', { get: () => width });
  const { result, rerender } = renderHook(
    ({ shrunk }) => useStoryCanvasScale({ current: canvas }, shrunk),
    { initialProps: { shrunk: false } },
  );
  expect(result.current.scale).toBe(1);

  width = 195;
  rerender({ shrunk: true });
  expect(result.current.scale).toBe(0.5);
  expect(result.current.readScale()).toBe(0.5);

  width = 390;
  rerender({ shrunk: false });
  expect(result.current.scale).toBe(1);
  expect(result.current.readScale()).toBe(1);

  // Another size of the screen is another size at rest.
  width = 360;
  rerender({ shrunk: false });
  expect(result.current.scale).toBe(1);
  width = 180;
  rerender({ shrunk: true });
  expect(result.current.scale).toBe(0.5);
});
