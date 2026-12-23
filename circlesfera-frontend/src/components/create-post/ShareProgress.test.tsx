import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../test/test-utils';
import ShareProgress from './ShareProgress';

describe('ShareProgress', () => {
  it('says how much has been sent', () => {
    renderWithProviders(
      <ShareProgress step={{ kind: 'uploading', sent: 0.458 }} />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('Uploading…');
    expect(screen.getByText('45 %')).toBeInTheDocument();
    expect(
      screen.getByRole('progressbar', { name: 'Uploading…' }),
    ).toHaveAttribute('aria-valuenow', '45');
  });

  it.each([
    ['preparing', 'Getting it ready…'],
    ['publishing', 'Publishing…'],
  ] as const)('gives no figure while %s', (kind, label) => {
    renderWithProviders(<ShareProgress step={{ kind }} />);

    expect(screen.getByRole('status')).toHaveTextContent(label);
    expect(screen.getByRole('progressbar')).not.toHaveAttribute(
      'aria-valuenow',
    );
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });
});
