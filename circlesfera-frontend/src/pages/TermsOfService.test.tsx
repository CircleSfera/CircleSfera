import { ADS_MIN_AGE, PAYER_MIN_AGE } from '@circlesfera/shared';
import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../locales/en.json';
import es from '../locales/es.json';
import { renderWithProviders } from '../test/test-utils';
import TermsOfService from './TermsOfService';

// Owner decision of 12 December 2026 (option A), approved word for word: the
// end of section 2, in force from 27 December 2026.
const ES_TEAMS =
  'Equipos en un perfil Business. El propietario de un perfil Business con el plan Business puede invitar hasta 5 personas a trabajar en él. Cada persona usa su propia cuenta, necesita tener activada la verificación en dos pasos para unirse y tiene un rol: un Administrador puede publicar, responder comentarios, ver las estadísticas y editar el perfil; un Editor puede publicar, responder comentarios y ver las estadísticas. Lo que publica un miembro aparece como publicado por el perfil Business, y el propietario puede ver qué persona hizo cada cosa. Solo el propietario lee los mensajes directos, crea promociones, gestiona el plan y el equipo, y puede eliminar el perfil. El propietario es responsable del perfil y de lo que el equipo hace en él. El acceso de un miembro queda en pausa mientras el perfil no tenga el plan Business, y el propietario puede retirar a un miembro en cualquier momento.';
const EN_TEAMS =
  "Teams on a Business profile. The owner of a Business profile on the Business plan can invite up to 5 people to work on it. Each person uses their own account, must have two-step verification on to join, and has a role: an Administrator can publish, answer comments, see the statistics and edit the profile; an Editor can publish, answer comments and see the statistics. What a member publishes is shown as published by the Business profile, and the owner can see which person did what. Only the owner reads direct messages, creates promotions, manages the plan and the team, and can delete the profile. The owner is responsible for the profile and for what the team does on it. A member's access is paused while the profile is not on the Business plan, and the owner can remove a member at any time.";

describe('TermsOfService teams on a Business profile', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is the text the owner approved, in Spanish and English', () => {
    expect(es.legal.terms.sections.s2_teams).toBe(ES_TEAMS);
    expect(en.legal.terms.sections.s2_teams).toBe(EN_TEAMS);
  });

  it('before 27 December 2026 is announced at the end of section 2, under the day it applies from', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-26T23:59:00Z'));
    renderWithProviders(<TermsOfService />, { lng: 'es' });

    const section = (await screen.findByText(ES_TEAMS)).closest('section');
    expect(section).toHaveAttribute('id', 'eligibility');
    expect(
      within(section as HTMLElement).getByText(
        'Desde el 27 de diciembre de 2026:',
      ),
    ).toBeInTheDocument();
  });

  it('says the day in English too', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-12T12:00:00Z'));
    renderWithProviders(<TermsOfService />);

    expect(await screen.findByText(EN_TEAMS)).toBeInTheDocument();
    expect(screen.getByText('From December 27, 2026:')).toBeInTheDocument();
  });

  it('from 27 December 2026 is part of section 2, without the announcement', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-27T00:00:00Z'));
    renderWithProviders(<TermsOfService />, { lng: 'es' });

    const section = (await screen.findByText(ES_TEAMS)).closest('section');
    expect(section).toHaveAttribute('id', 'eligibility');
    expect(screen.queryByText(/^Desde el /)).not.toBeInTheDocument();
  });
});

// Owner-approved texts of 2026-12-05. The ages come from the rules the
// backend applies: PAYER_MIN_AGE before every checkout, ADS_MIN_AGE for who
// may be shown a promotion.
describe('TermsOfService texts', () => {
  const esPlans = es.legal.terms.sections.s6_content;
  const enPlans = en.legal.terms.sections.s6_content;
  const esPromotions = es.legal.terms.sections.s8_content;
  const enPromotions = en.legal.terms.sections.s8_content;

  it('only adults pay, and a plan with a badge needs the identity verified first', () => {
    expect(esPlans).toContain(
      `Solo pueden pagar las personas de ${PAYER_MIN_AGE} años o más, según la fecha de nacimiento de su cuenta; si has verificado tu identidad, cuenta la de tu documento. Para comprar un plan con insignia, antes tienes que verificar tu identidad con tu documento y un selfie, a través de Stripe.`,
    );
    expect(enPlans).toContain(
      `Only people aged ${PAYER_MIN_AGE} or over can pay, by the date of birth on their account; if you have verified your identity, the one on your document counts. To buy a plan with a badge, you must first verify your identity with your document and a selfie, through Stripe.`,
    );
  });

  it('a failed renewal keeps the plan while Stripe retries, and the top plans see no promotions or ads', () => {
    expect(esPlans).toContain(
      'Si falla el cobro de una renovación, mantienes el plan mientras Stripe vuelve a intentarlo; si no lo consigue, pierdes sus ventajas. Con Premium, Elite Creator o Business, el perfil no ve contenido promocionado ni anuncios.',
    );
    expect(enPlans).toContain(
      'If a renewal payment fails, you keep the plan while Stripe tries again; if it does not succeed, you lose its benefits. With Premium, Elite Creator or Business, the profile sees no promoted content and no ads.',
    );
  });

  // Selling worldwide with each country's tax is not built: its sentence
  // waits for it.
  it('does not yet say plans are sold worldwide', () => {
    expect(esPlans).not.toMatch(/todo el mundo|según tu país/);
    expect(enPlans).not.toMatch(/worldwide|for your country/);
  });

  it('says how a promotion is bought, who sees it and what is refunded', () => {
    expect(esPromotions).toBe(
      `Puedes promocionar contenido eligiendo un presupuesto por día y una duración. Pagas el total por adelantado, y ningún día se gasta más que el presupuesto diario. La promoción empieza en cuanto pagas. Al comprarla pides que empiece ya y aceptas que pierdes tu derecho de desistimiento de 14 días en cuanto empiece. Las promociones solo se muestran a personas de ${ADS_MIN_AGE} años o más, y nunca a perfiles con Premium, Elite Creator o Business. La promoción debe cumplir estas normas. Si la cancelas o la rechazamos, te devolvemos el presupuesto que no se haya gastado. Si la promoción termina en su fecha sin haber gastado todo el presupuesto, te devolvemos lo no gastado.`,
    );
    expect(enPromotions).toBe(
      `You can promote content by choosing a budget per day and a length. You pay the total in advance, and no day spends more than the daily budget. The promotion starts as soon as you pay. When you buy it, you ask for it to start right away and accept that you lose your 14-day right of withdrawal once it starts. Promotions are only shown to people aged ${ADS_MIN_AGE} or over, and never to profiles with Premium, Elite Creator or Business. The promotion must follow these rules. If you cancel it or we reject it, we refund the budget not spent. If the promotion ends on its date without spending the whole budget, we refund what was not spent.`,
    );
  });
});
