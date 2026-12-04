import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import en from '../locales/en.json';
import es from '../locales/es.json';
import { renderWithProviders } from '../test/test-utils';
import PrivacyPolicy from './PrivacyPolicy';

const SECTION_COUNT = 9;

describe('PrivacyPolicy', () => {
  it('shows every section of the policy', async () => {
    const { i18n } = renderWithProviders(<PrivacyPolicy />);

    for (let i = 1; i <= SECTION_COUNT; i++) {
      expect(
        (
          await screen.findAllByText(
            // The page shows the number of a section apart from its title.
            i18n!
              .t(`legal.privacy.sections.s${i}_title`)
              .replace(/^\d+\.\s*/, ''),
          )
        ).length,
      ).toBeGreaterThan(0);
    }
  });

  it.each([
    ['es', es],
    ['en', en],
  ])(
    'the %s policy has no unfilled placeholders and covers automated decisions',
    (_lang, locale) => {
      const sections = locale.legal.privacy.sections as Record<string, string>;
      const text = Object.values(sections).join('\n');

      expect(Object.keys(sections)).toHaveLength(SECTION_COUNT * 2);
      expect(text).not.toMatch(/\[[^\]]+\]|\{\{/);
      expect(text).toMatch(/72/);
      expect(text).toContain('legal@circlesfera.com');
    },
  );

  // Founding creators are retired (owner, 2026-12-04): the payments bullet
  // no longer speaks of an IP address sent to Stripe for a free year's VAT.
  // What Stripe does not see in its review (owner-approved, 2026-11-25)
  // stays.
  it('says nothing of founding creators, and what Stripe does not see in its review', () => {
    expect(es.legal.privacy.sections.s2_content).toContain(
      '• Pagos: si compras un plan o una promoción, los identificadores de Stripe y el historial de pagos. Los datos de tu tarjeta los gestiona Stripe; nosotros no los vemos.\n• Seguridad:',
    );
    expect(es.legal.privacy.sections.s2_content).not.toMatch(
      /creador fundador|año gratis/,
    );
    expect(es.legal.privacy.sections.s5_content).toContain(
      'para cumplir sus obligaciones como proveedor de pagos. En esa revisión no ve tu correo ni tus mensajes. No vendemos tus datos.',
    );
    expect(es.legal.privacy.sections.s5_content).not.toContain('dirección IP');
    expect(en.legal.privacy.sections.s2_content).toContain(
      'Your card details are handled by Stripe; we never see them.\n• Security:',
    );
    expect(en.legal.privacy.sections.s2_content).not.toMatch(
      /founding creator|free year/,
    );
    expect(en.legal.privacy.sections.s5_content).toContain(
      'In that review it does not see your email or your messages.',
    );
    expect(en.legal.privacy.sections.s5_content).not.toContain('IP address');
  });
});
