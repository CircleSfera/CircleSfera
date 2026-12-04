import { describe, expect, it } from 'vitest';
import en from './en.json';
import es from './es.json';

// Rules the app's text keeps, from the owner's decisions and from what the
// code does. Each test names the rule and what it was written against.

/** The key paths whose text matches `pattern`. */
function matching(
  node: unknown,
  pattern: RegExp,
  path: string[] = [],
): string[] {
  if (typeof node === 'string') {
    return pattern.test(node) ? [path.join('.')] : [];
  }
  if (node && typeof node === 'object') {
    return Object.entries(node).flatMap(([key, value]) =>
      matching(value, pattern, [...path, key]),
    );
  }
  return [];
}

// The plans whose features include `priority_support`
// (circlesfera-backend/scripts/plan-catalog.ts). Support answers their
// requests first (PlanServiceLevel in the helpdesk host); Verified and Edits
// Studio Pro are paid plans without it.
const PRIORITY_SUPPORT_PLANS = ['Premium', 'Elite Creator', 'Business'];

describe('support answered first', () => {
  it('names the plans with priority support, not any plan', () => {
    const esText = es.pricingPage.assurances.support_desc;
    const enText = en.pricingPage.assurances.support_desc;
    for (const plan of PRIORITY_SUPPORT_PLANS) {
      expect(esText).toContain(plan);
      expect(enText).toContain(plan);
    }
    expect(esText).not.toMatch(/con un plan/i);
    expect(enText).not.toMatch(/with a plan/i);
  });
});

describe('the promise of CircleSfera (BD-037)', () => {
  // Advertising chosen with the Pixel or by audiences (PD-084) is not the
  // person's choice, so no text says the person decides what stays in their
  // feed or which recommendations they get, nor that they are in control.
  const CHOOSES_THE_FEED = new RegExp(
    [
      'qué se queda en tu feed',
      'what stays in your feed',
      'qué recomendaciones recibes',
      'which recommendations you get',
      'el control es tuyo',
      'you are in control',
      'tus reglas',
      'your rules',
      'control explícito',
      'explicit control',
    ].join('|'),
    'i',
  );

  it('catches each way it was written', () => {
    for (const old of [
      'Tú decides qué se queda en tu feed.',
      'You decide what stays in your feed.',
      'Tú decides quién puede interactuar contigo, qué se queda en tu feed y qué recomendaciones recibes.',
      'You decide who can interact with you, what stays in your feed and which recommendations you get.',
      'El control es tuyo',
      'You are in control',
      'Tu experiencia, tus reglas.',
      'Your experience, your rules.',
      'stories y highlights con control explícito.',
      'stories, and highlights with explicit control.',
    ]) {
      expect(CHOOSES_THE_FEED.test(old)).toBe(true);
    }
  });

  it('no text in Spanish or English says the person decides their feed', () => {
    expect(matching(es, CHOOSES_THE_FEED)).toEqual([]);
    expect(matching(en, CHOOSES_THE_FEED)).toEqual([]);
  });

  it('the feed page of Explore says the promise', () => {
    expect(es.explore.features.feed.points.p3.title).toBe(
      'Siempre sabes por qué lo ves',
    );
    expect(en.explore.features.feed.points.p3.title).toBe(
      'You always know why you see it',
    );
    expect(es.explore.features.feed.seo_desc).toContain(
      'Siempre sabes por qué lo ves.',
    );
    expect(en.explore.features.feed.seo_desc).toContain(
      'You always know why you see it.',
    );
  });

  it('the principles page opens with knowing why you see it', () => {
    expect(es.landing.principles.title).toMatch(/^Sabes por qué lo ves\./);
    expect(en.landing.principles.title).toMatch(/^You know why you see it\./);
  });
});

describe('Spanish names', () => {
  it('writes "Mejores amigos", never "Mejores Amigos"', () => {
    expect(matching(es, /Mejores Amigos/)).toEqual([]);
    expect(es.settings.tabs.close_friends.label).toBe('Mejores amigos');
  });

  // Canonical Terminology: the account type is "Business" ("perfil
  // Business"); "empresa" names only the company itself, as in "Empresa
  // verificada".
  it('names the Business account type "Business", not negocio or empresa', () => {
    expect(
      matching(
        es,
        /perfil(es)? de (creador y de )?(negocio|empresa)|cuenta de empresa/i,
      ),
    ).toEqual([]);
    expect(es.settings.profile.types.business.label).toBe('Business');
    expect(es.creator.nav.business).toBe('Business');
    expect(es.admin.verification.account_business).toBe('Cuenta Business');
    expect(es.admin.verification.level_business).toMatch(/^Business /);
    expect(es.profile.badges.business).toBe('Perfil Business');
    expect(es.profile.badges.company).toBe('Empresa verificada');
  });

  // Canonical Terminology rules out "ad" for a promotion: a promoted post is
  // "Promocionado". The label is also the start of the button's accessible
  // name, so what is seen is what is heard.
  it('labels a promoted post "Promocionado", as its button is named', () => {
    expect(es.post.header.promoted).toBe('Promocionado');
    expect(es.post.why.open.startsWith(es.post.header.promoted)).toBe(true);
    expect(en.post.why.open.startsWith(en.post.header.promoted)).toBe(true);
  });
});

describe('badge names', () => {
  // The VERIFIED level comes with the Verified and the Premium plans
  // (scripts/plan-catalog.ts), so its badge is not named after Premium.
  it('names the blue badge "Verificado" / "Verified", not after a plan', () => {
    expect(es.profile.badges).not.toHaveProperty('premium');
    expect(en.profile.badges).not.toHaveProperty('premium');
    expect(es.profile.badges.verified).toBe('Verificado');
    expect(en.profile.badges.verified).toBe('Verified');
  });
});

describe('Billing benefits', () => {
  // A benefit shown in Billing is one a plan includes today
  // (pricingPage.features names them); "Pro insights" was none.
  it('names advanced analytics as the pricing page does, with the plans that have it', () => {
    expect(es.settings.billing.advanced_analytics).toBe(
      es.pricingPage.features.advanced_analytics,
    );
    expect(en.settings.billing.advanced_analytics).toBe(
      en.pricingPage.features.advanced_analytics,
    );
    for (const text of [
      es.settings.billing.advanced_analytics_desc,
      en.settings.billing.advanced_analytics_desc,
    ]) {
      expect(text).toContain('Elite Creator');
      expect(text).toContain('Business');
    }
    expect(es.settings.billing).not.toHaveProperty('pro_insights');
    expect(en.settings.billing).not.toHaveProperty('pro_insights');
  });
});
