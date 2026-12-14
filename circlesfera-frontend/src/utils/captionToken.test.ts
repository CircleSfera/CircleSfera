import { describe, expect, it } from 'vitest';
import { completeToken, tokenAt } from './captionToken';

describe('the mention or hashtag being written', () => {
  it('is the word with @ or # right before the cursor', () => {
    expect(tokenAt('Hola @an', 8)).toEqual({
      kind: 'mention',
      query: 'an',
      start: 5,
    });
    expect(tokenAt('#mar', 4)).toEqual({
      kind: 'hashtag',
      query: 'mar',
      start: 0,
    });
    expect(tokenAt('Día de #playa_2', 15)?.query).toBe('playa_2');
  });

  it('is none inside a word, after a space, or for an e-mail address', () => {
    expect(tokenAt('Hola @ana ', 10)).toBeNull();
    expect(tokenAt('ana@mail', 8)).toBeNull();
    expect(tokenAt('Hola', 4)).toBeNull();
  });

  it('is a mention only while it has what a username is made of', () => {
    expect(tokenAt('Hola @john.d', 12)?.query).toBe('john.d');
    expect(tokenAt('Hola @josé', 10)).toBeNull();
    // Nor after / or one of !#$%&*@ (PD-111): a web address, a double @.
    expect(tokenAt('youtube.com/@an', 15)).toBeNull();
    expect(tokenAt('ana@@gm', 7)).toBeNull();
    expect(tokenAt('!@an', 4)).toBeNull();
    expect(tokenAt('Hola (@an', 9)).toEqual({
      kind: 'mention',
      query: 'an',
      start: 6,
    });
    expect(tokenAt('En #café', 8)?.query).toBe('café');
  });

  it('is replaced by the one chosen, with a space, and the cursor after it', () => {
    const text = 'Con @an y más';
    const token = tokenAt(text, 7);
    if (!token) throw new Error('no token');
    expect(completeToken(text, token, 7, 'ana')).toEqual({
      text: 'Con @ana y más',
      cursor: 9,
    });
  });

  it('takes the rest of a word the cursor was in the middle of', () => {
    const text = 'Ver #pla y';
    const token = tokenAt(text, 6);
    if (!token) throw new Error('no token');
    expect(completeToken(text, token, 6, 'playa').text).toBe('Ver #playa y');
  });

  // Only the rest of the name is replaced: what closes it stays.
  it('keeps the punctuation right after the name, without a space before it', () => {
    const text = 'Hola (@an)';
    const token = tokenAt(text, 9);
    if (!token) throw new Error('no token');
    expect(completeToken(text, token, 9, 'ana')).toEqual({
      text: 'Hola (@ana)',
      cursor: 10,
    });

    const tagged = 'Ver #pla, ya';
    const tag = tokenAt(tagged, 8);
    if (!tag) throw new Error('no token');
    expect(completeToken(tagged, tag, 8, 'playa').text).toBe('Ver #playa, ya');
  });

  it('takes the rest of a name the cursor was in the middle of, and keeps what closes it', () => {
    const text = 'Hola (@an.ru!) y';
    const token = tokenAt(text, 9);
    if (!token) throw new Error('no token');
    expect(completeToken(text, token, 9, 'ana.ruiz')).toEqual({
      text: 'Hola (@ana.ruiz!) y',
      cursor: 15,
    });
  });
});
