import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import type { StoryElement } from '../../types';
import DraggableStoryElement from './DraggableStoryElement';

const piece = {
  id: 'p',
  type: 'sticker',
  content: '🔥',
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
} as StoryElement;

const zOf = (props: { isSelected: boolean; isActive?: boolean }) => {
  const { unmount } = renderWithProviders(
    <DraggableStoryElement el={piece} onPointerDown={vi.fn()} {...props} />,
  );
  const z = screen.getByTestId('story-element').style.zIndex;
  unmount();
  return Number(z);
};

describe('DraggableStoryElement', () => {
  it('puts the piece under the fingers above a selected one', () => {
    expect(zOf({ isSelected: true, isActive: true })).toBeGreaterThan(
      zOf({ isSelected: true }),
    );
    expect(zOf({ isSelected: true })).toBeGreaterThan(
      zOf({ isSelected: false }),
    );
  });

  it('gets smaller with the canvas, over the same part of the picture', () => {
    renderWithProviders(
      <DraggableStoryElement
        el={{ ...piece, x: 100, y: -40, scale: 2 }}
        canvasScale={0.5}
        onPointerDown={vi.fn()}
        isSelected={false}
      />,
    );
    expect(screen.getByTestId('story-element').style.transform).toBe(
      'translate(50px, -20px) translate(-50%, -50%) scale(1) rotate(0deg)',
    );
  });

  it('shows a text in the lines it was written in, and not in half of the canvas', () => {
    const show = (written?: StoryElement['written']) => {
      const { unmount } = renderWithProviders(
        <DraggableStoryElement
          el={{
            ...piece,
            type: 'text',
            content: 'Feliz cumpleaños Lucía',
            written,
          }}
          onPointerDown={vi.fn()}
          isSelected={false}
        />,
      );
      const el = screen.getByTestId('story-element');
      const found = { width: el.style.width, text: el.textContent?.trim() };
      unmount();
      return found;
    };

    expect(show()).toEqual({
      width: 'max-content',
      text: 'Feliz cumpleaños Lucía',
    });
    expect(show({ lines: ['Feliz cumpleaños', 'Lucía'], width: 200 })).toEqual({
      width: 'max-content',
      text: 'Feliz cumpleaños\nLucía',
    });
  });

  it('paints an answer card into the picture, at the width of a sticker', () => {
    renderWithProviders(
      <DraggableStoryElement
        el={{
          ...piece,
          type: 'answer',
          content: JSON.stringify({ prompt: 'Ask me', answer: 'Why?' }),
        }}
        onPointerDown={vi.fn()}
        isSelected={false}
      />,
    );

    const el = screen.getByTestId('story-element');
    expect(el.style.width).toBe('82%');
    expect(el).toHaveTextContent('Ask me');
    expect(el).toHaveTextContent('Why?');
    expect(el).not.toHaveAttribute('data-export-ignore');
  });
});
