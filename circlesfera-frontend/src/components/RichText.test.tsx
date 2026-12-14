import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import RichText from './RichText';

const show = (text: string) =>
  render(
    <MemoryRouter>
      <RichText text={text} />
    </MemoryRouter>,
  );

/** Each link of the text: what it reads and where it goes. */
const links = () =>
  screen
    .queryAllByRole('link')
    .map((a) => [a.textContent, a.getAttribute('href')]);

describe('RichText mentions', () => {
  it('links the whole username, dots and underscores included', () => {
    show('Con @john.doe y @john_doe');
    expect(links()).toEqual([
      ['@john.doe', '/john.doe'],
      ['@john_doe', '/john_doe'],
    ]);
  });

  it('leaves the dots that end a sentence out of the name', () => {
    const { container } = show('Gracias @ana. Y a @bea...');
    expect(links()).toEqual([
      ['@ana', '/ana'],
      ['@bea', '/bea'],
    ]);
    expect(container.textContent).toBe('Gracias @ana. Y a @bea...');
  });

  it('links a mention inside punctuation, and not the punctuation', () => {
    const { container } = show('Hola @ana, (@bea) ¡@cris!');
    expect(links()).toEqual([
      ['@ana', '/ana'],
      ['@bea', '/bea'],
      ['@cris', '/cris'],
    ]);
    expect(container.textContent).toBe('Hola @ana, (@bea) ¡@cris!');
  });

  it('links nobody in an e-mail address', () => {
    const { container } = show('Escribe a ana@gmail.com o josé@x.es');
    expect(links()).toEqual([]);
    expect(container.textContent).toBe('Escribe a ana@gmail.com o josé@x.es');
  });

  // PD-111, as twitter-text.
  it('links nobody whose name runs on into a letter no username has', () => {
    const { container } = show('@josé');
    expect(links()).toEqual([]);
    expect(container.textContent).toBe('@josé');
  });

  it('links nobody inside a web address', () => {
    const text = 'https://www.youtube.com/@ana.b/videos y youtube.com/@bea';
    const { container } = show(text);
    expect(links()).toEqual([]);
    expect(container.textContent).toBe(text);
  });

  it('links no name longer than a username may be', () => {
    show(`@${'a'.repeat(31)} @${'b'.repeat(30)}.`);
    expect(links()).toEqual([[`@${'b'.repeat(30)}`, `/${'b'.repeat(30)}`]]);
  });

  it('still links hashtags, accents included', () => {
    show('#café con @ana');
    expect(links().map(([text]) => text)).toEqual(['#café', '@ana']);
    expect(links()[1]).toEqual(['@ana', '/ana']);
  });
});
