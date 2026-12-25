import { describe, expect, it } from 'vitest';
import en from './en.json';
import es from './es.json';

// CircleSfera's promise is "Siempre sabes por qué lo ves" / "You always know
// why you see it". With advertising chosen by the Pixel or by audiences,
// not everything shown is the person's choice, so no text
// of the app may promise that the person decides or chooses what they see,
// nor repeat the promise it replaced ("a social network built to give you
// more control").
const OLD_PROMISE = new RegExp(
  [
    'you (decide|choose) what you see',
    '(decides?|eliges?) (qué|lo que) ves',
    'para que tú tengas el control',
    'built to give you more control',
  ].join('|'),
  'i',
);

function claims(node: unknown, path: string[] = []): string[] {
  if (typeof node === 'string') {
    return OLD_PROMISE.test(node) ? [path.join('.')] : [];
  }
  if (node && typeof node === 'object') {
    return Object.entries(node).flatMap(([key, value]) =>
      claims(value, [...path, key]),
    );
  }
  return [];
}

describe('the promise of CircleSfera', () => {
  it('no text in Spanish or English promises that the person decides or chooses what they see', () => {
    expect(claims(es)).toEqual([]);
    expect(claims(en)).toEqual([]);
  });

  it('catches each way the old promise was written', () => {
    for (const old of [
      'Tú eliges qué ves y quién puede interactuar contigo.',
      'Tú decides qué ves.',
      'You choose what you see and who can reach you.',
      'You decide what you see.',
      'Una red social hecha para que tú tengas el control.',
      'A social network built to give you more control.',
    ]) {
      expect(claims({ text: old })).toEqual(['text']);
    }
  });

  it('the landing, its footer and its search description say the promise in both languages', () => {
    expect(es.landing.hero.title).toBe('Tu mundo, conectado.');
    expect(en.landing.hero.title).toBe('Your World, Connected.');
    expect(es.landing.hero.subtitle).toContain('Siempre sabes por qué ves');
    expect(en.landing.hero.subtitle).toContain('You always know why you see');
    expect(es.landing.footer.desc).toBe('Siempre sabes por qué lo ves.');
    expect(en.landing.footer.desc).toBe('You always know why you see it.');
    expect(es.landing.seo.description).toContain(
      'Siempre sabes por qué lo ves.',
    );
    expect(en.landing.seo.description).toContain(
      'You always know why you see it.',
    );
  });
});
