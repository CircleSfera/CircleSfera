import {
  AD_CAMPAIGN_COST_MAX_CENTS,
  AD_DAILY_BUDGET_MAX_CENTS,
  AD_DAILY_BUDGET_MIN_CENTS,
  AD_SET_DAYS_MAX,
  AD_VIEWS_PER_CENT,
  ADS_MIN_AGE,
} from '@circlesfera/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GuestFooter } from '../components/marketing';
import { LegalDocumentChips } from '../components/marketing/LegalSubscreen';
import en from '../locales/en.json';
import es from '../locales/es.json';
import { renderWithProviders } from '../test/test-utils';
import AdvertisingTerms from './AdvertisingTerms';

const SECTION_COUNT = 15;

describe('AdvertisingTerms', () => {
  // Not part of the DOM the tests run on.
  const scrolled = vi.fn();
  beforeEach(() => {
    scrolled.mockClear();
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled(this.id);
    };
  });
  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  // The figures a company accepts are the ones the server applies.
  it('says the price, the limits and the age the server applies', () => {
    const esText = Object.values(es.legal.ad_terms.sections).join('\n');
    const enText = Object.values(en.legal.ad_terms.sections).join('\n');
    const euros = (cents: number, lng: string) =>
      // Always with its thousands mark, as the texts write them.
      new Intl.NumberFormat(lng, { useGrouping: 'always' } as never).format(
        cents / 100,
      );
    const price = 1000 / AD_VIEWS_PER_CENT;

    expect(esText).toContain(
      `Cada mil visualizaciones cuestan ${euros(price, 'es')} €, IVA no incluido.`,
    );
    expect(enText).toContain(
      `A thousand views cost €${euros(price, 'en')}, VAT not included.`,
    );
    expect(esText).toContain(
      `de entre ${euros(AD_DAILY_BUDGET_MIN_CENTS, 'es')} € y ${euros(AD_DAILY_BUDGET_MAX_CENTS, 'es')} € al día de media. Una campaña puede costar hasta ${euros(AD_CAMPAIGN_COST_MAX_CENTS, 'es')} € y cada conjunto de anuncios puede durar hasta ${AD_SET_DAYS_MAX} días.`,
    );
    expect(enText).toContain(
      `of between €${euros(AD_DAILY_BUDGET_MIN_CENTS, 'en')} and €${euros(AD_DAILY_BUDGET_MAX_CENTS, 'en')} a day on average. A campaign can cost up to €${euros(AD_CAMPAIGN_COST_MAX_CENTS, 'en')} and each ad set can last up to ${AD_SET_DAYS_MAX} days.`,
    );
    expect(esText).toContain(`personas de ${ADS_MIN_AGE} años o más`);
    expect(enText).toContain(`people aged ${ADS_MIN_AGE} or over`);
  });

  it.each([
    ['es', es],
    ['en', en],
  ] as const)('shows every section, in %s', async (lng, locale) => {
    const sections = locale.legal.ad_terms.sections as Record<string, string>;
    expect(Object.keys(sections)).toHaveLength(SECTION_COUNT * 2);

    const { container } = renderWithProviders(<AdvertisingTerms />, { lng });
    await screen.findByRole('heading', {
      level: 1,
      name: locale.legal.ad_terms.header_title,
    });

    const drawn = [...container.querySelectorAll('section[id]')];
    expect(drawn).toHaveLength(SECTION_COUNT);
    drawn.forEach((section, index) => {
      expect(
        within(section as HTMLElement).getByRole('heading', {
          name: sections[`s${index + 1}_title`].replace(/^\d+\.\s*/, ''),
        }),
      ).toBeInTheDocument();
      expect(section.textContent).toContain(sections[`s${index + 1}_content`]);
    });
  });

  it('is linked from the footer and from the other legal pages', () => {
    renderWithProviders(
      <>
        <GuestFooter />
        <LegalDocumentChips />
      </>,
      { lng: 'es' },
    );
    const links = screen.getAllByRole('link', { name: 'Publicidad' });
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).toHaveAttribute('href', '/advertising-terms');
    }
  });

  it('goes to the section the address names', async () => {
    renderWithProviders(<AdvertisingTerms />, {
      routerProps: { initialEntries: ['/advertising-terms#refunds'] },
    });
    await waitFor(() => expect(scrolled.mock.calls).toEqual([['refunds']]));
  });
});
