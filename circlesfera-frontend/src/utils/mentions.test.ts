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

  it('ends the name at a letter no username has', () => {
    expect(extractMentionNames('@josé')).toEqual(['jos']);
  });

  it('reads no name longer than 30 characters', () => {
    expect(extractMentionNames(`@${'a'.repeat(31)}`)).toEqual([]);
    expect(extractMentionNames(`@${'a'.repeat(30)}..`)).toEqual([
      'a'.repeat(30),
    ]);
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
