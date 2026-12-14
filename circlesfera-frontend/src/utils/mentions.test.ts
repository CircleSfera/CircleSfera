import {
  extractMentionNames,
  findMentions,
  MENTION_PATTERN,
} from '@circlesfera/shared';
import { describe, expect, it } from 'vitest';
import { splitTagged } from './mentions';

// The rule lives in circlesfera-shared (constants/mentions.ts), which has no
// test runner of its own: it is checked here, where it is first used.
describe('extractMentionNames (circlesfera-shared)', () => {
  it('reads dotted and underscored names whole, once each', () => {
    expect(extractMentionNames('@john.doe, @john_doe y @john.doe')).toEqual([
      'john.doe',
      'john_doe',
    ]);
  });

  it('drops the dots that end a sentence', () => {
    expect(extractMentionNames('Gracias @ana.')).toEqual(['ana']);
    expect(extractMentionNames('@bea... y @...')).toEqual(['bea']);
  });

  it('reads a mention inside punctuation', () => {
    expect(extractMentionNames('(@ana) @bea, ¡@cris! "@dani"')).toEqual([
      'ana',
      'bea',
      'cris',
      'dani',
    ]);
  });

  it('reads no e-mail address, nor an @ after a letter, digit, _ or .', () => {
    expect(extractMentionNames('ana@gmail.com josé@x.es 1@a _@b .@c')).toEqual(
      [],
    );
  });

  // PD-111, as twitter-text: what comes right before an @ or right after its
  // name can undo a mention.
  it('reads no mention whose name runs on into a letter no username has, or into an @', () => {
    expect(extractMentionNames('@josé')).toEqual([]);
    expect(extractMentionNames('hola @josé y @ana')).toEqual(['ana']);
    expect(extractMentionNames('@ab1é @ana.é @Ωmega @ana@bea')).toEqual([]);
  });

  it('reads no @ after / or after one of !#$%&*@', () => {
    expect(
      extractMentionNames(
        '/@a !@b #@c $@d %@e &@f *@g @@h ＠@i ana@@gmail.com',
      ),
    ).toEqual([]);
    // Other punctuation still opens a mention.
    expect(extractMentionNames('-@ana :@bea =@cris')).toEqual([
      'ana',
      'bea',
      'cris',
    ]);
  });

  it('reads no @ inside a web address', () => {
    expect(
      extractMentionNames(
        'mira https://www.youtube.com/@ana.b/videos y youtube.com/@bea',
      ),
    ).toEqual([]);
    expect(
      extractMentionNames('https://x.com/?u=@ana o www.x.es?@bea'),
    ).toEqual([]);
    // The address ends at a space: a mention after it counts.
    expect(extractMentionNames('https://x.com @cris')).toEqual(['cris']);
  });

  it('reads no name longer than 30 characters', () => {
    expect(extractMentionNames(`@${'a'.repeat(31)}`)).toEqual([]);
    expect(extractMentionNames(`@${'a'.repeat(30)}..`)).toEqual([
      'a'.repeat(30),
    ]);
  });

  // CodeQL: dropping the end dots with a pattern took time growing with the
  // square of a run of dots; text people write must not slow the server.
  it('reads a 100k-character run of dots and letters at once', () => {
    const texts = [
      `@a${'.'.repeat(100_000)}b`,
      `@${'a.'.repeat(50_000)}`,
      `${'@.'.repeat(50_000)}`,
      `(@${'.'.repeat(100_000)}é`,
    ];
    const started = performance.now();
    for (const text of texts) {
      expect(text.length).toBeGreaterThanOrEqual(100_000);
      expect(extractMentionNames(text)).toEqual([]);
    }
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('says where each mention is, and is not upset by a used pattern', () => {
    MENTION_PATTERN.lastIndex = 5;
    expect(findMentions('Hola @ana.')).toEqual([
      { name: 'ana', start: 5, end: 9 },
    ]);
    expect(extractMentionNames(null)).toEqual([]);
  });
});

describe('splitTagged', () => {
  it('cuts the text into plain text, mentions and hashtags', () => {
    expect(
      splitTagged('Hola @ana. #mar', /(#\w+)/g).map((p) => [p.kind, p.text]),
    ).toEqual([
      ['text', 'Hola '],
      ['mention', '@ana'],
      ['text', '. '],
      ['hashtag', '#mar'],
    ]);
  });
});
