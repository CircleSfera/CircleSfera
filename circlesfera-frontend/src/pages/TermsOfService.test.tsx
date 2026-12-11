import { ADS_MIN_AGE, PAYER_MIN_AGE } from '@circlesfera/shared';
import { describe, expect, it } from 'vitest';
import en from '../locales/en.json';
import es from '../locales/es.json';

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
