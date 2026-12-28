import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import { Dialog } from './Dialog';

describe('Dialog', () => {
  it('labels the close control from the catalog', () => {
    const { i18n } = renderWithProviders(
      <Dialog isOpen title="Account" onClose={vi.fn()}>
        Body
      </Dialog>,
    );

    expect(
      screen.getByRole('button', { name: i18n!.t('common.close_dialog') }),
    ).toBeInTheDocument();
    expect(i18n!.t('common.close_dialog')).toBe('Close dialog');
  });

  it('stands on the flat base colour, with no wash or glow of the brand behind it', () => {
    renderWithProviders(
      <Dialog isOpen title="Account" onClose={vi.fn()}>
        Body
      </Dialog>,
    );

    const overlay = screen.getByRole('dialog').parentElement as HTMLElement;
    expect(overlay.style.background).toBe('var(--surface-base)');
    expect(overlay.style.background).not.toMatch(/gradient/);
  });

  it('is no taller than the screen, unless it says its own limit', () => {
    const { rerender } = renderWithProviders(
      <Dialog isOpen onClose={vi.fn()} title="Long">
        text
      </Dialog>,
    );
    expect(screen.getByRole('dialog')).toHaveClass('max-h-full');

    rerender(
      <Dialog isOpen onClose={vi.fn()} title="Long" className="max-h-[90vh]">
        text
      </Dialog>,
    );
    expect(screen.getByRole('dialog')).toHaveClass('max-h-[90vh]');
    expect(screen.getByRole('dialog')).not.toHaveClass('max-h-full');
  });

  it('uses the Spanish close label', () => {
    const { i18n } = renderWithProviders(
      <Dialog isOpen title="Cuenta" onClose={vi.fn()}>
        Cuerpo
      </Dialog>,
      { lng: 'es' },
    );

    expect(i18n!.t('common.close_dialog')).toBe('Cerrar diálogo');
    expect(
      screen.getByRole('button', { name: i18n!.t('common.close_dialog') }),
    ).toBeInTheDocument();
  });
});
