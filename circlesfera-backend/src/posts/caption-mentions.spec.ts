import { MENTION_LIMIT_CAPTION } from '@circlesfera/shared';
import { describe, expect, it } from 'vitest';
import { captionMentions } from './caption-mentions.js';

describe('captionMentions', () => {
  it('reads each username once, at the start or after a space', () => {
    expect(captionMentions('@ana hola @bea.x y @ana otra vez')).toEqual([
      'ana',
      'bea.x',
    ]);
  });

  it('takes no e-mail address and nothing from an empty caption', () => {
    expect(captionMentions('escribe a hola@circlesfera.com')).toEqual([]);
    expect(captionMentions('ana@gmail.com')).toEqual([]);
    expect(captionMentions('')).toEqual([]);
    expect(captionMentions(null)).toEqual([]);
  });

  it('reads the shared rule: punctuation around a name is not part of it', () => {
    expect(captionMentions('Gracias @ana.')).toEqual(['ana']);
    expect(captionMentions('@ana, @bea y @cris...')).toEqual([
      'ana',
      'bea',
      'cris',
    ]);
    expect(captionMentions('con (@ana) y "@bea"')).toEqual(['ana', 'bea']);
  });

  it('reads a name written in several cases once, as first written', () => {
    expect(captionMentions('@Ana @ana @ANA @bea')).toEqual(['Ana', 'bea']);
  });

  it(`keeps the first ${MENTION_LIMIT_CAPTION} names, a repeated one counted once`, () => {
    const names = Array.from({ length: 21 }, (_, i) => `user${i + 1}`);
    const caption = `@USER1 ${names.map((n) => `@${n}`).join(' ')}`;

    expect(captionMentions(caption)).toEqual([
      'USER1',
      ...names.slice(1, MENTION_LIMIT_CAPTION),
    ]);
  });
});
