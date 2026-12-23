import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import StoryTemplatesPanel from './StoryTemplatesPanel';

describe('StoryTemplatesPanel', () => {
  afterEach(() => i18n.changeLanguage('en'));

  it.each([
    ['es', 'Cita', ['«Tu cita aquí»', '— Autor']],
    ['en', 'Quote', ['“Your quote here”', '— Author']],
  ])(
    'gives a template its words in the language of the person (%s)',
    async (language, name, words) => {
      await i18n.changeLanguage(language);
      const apply = vi.fn();
      render(<StoryTemplatesPanel onApplyTemplate={apply} />);

      fireEvent.click(screen.getByRole('button', { name: new RegExp(name) }));

      expect(
        apply.mock.calls[0][0].elements.map(
          (element: { content: string }) => element.content,
        ),
      ).toEqual(words);
    },
  );

  it('leaves the emoji of a template as it is', () => {
    const apply = vi.fn();
    render(<StoryTemplatesPanel onApplyTemplate={apply} />);

    fireEvent.click(screen.getByRole('button', { name: /Announcement/ }));

    expect(apply.mock.calls[0][0].elements[0].content).toBe('🎉');
  });
});
