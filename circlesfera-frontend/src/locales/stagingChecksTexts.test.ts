import { describe, expect, it } from 'vitest';
import en from './en.json';

// The checks of staging find the controls by their English text, and only run
// once a change is there. A text that is changed here and not in them is told
// before that.
const CHECKS = import.meta.glob<string>('../../../e2e-staging/*.spec.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
});

// Named by the provider's own pages, not by the app.
const NOT_OURS = ['autocompleteSetting', 'Submit'];

function texts(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return Object.values(value as object).flatMap(texts);
}

/** A text of the app as a pattern: what it fills in can be anything. */
function pattern(text: string): RegExp {
  const parts = text
    .split(/\{\{[^}]+\}\}/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${parts.join('.+')}$`);
}

describe('the texts the checks of staging look for', () => {
  // One that is only what it fills in would match anything.
  const known = texts(en)
    .filter((text) => /\p{L}{2}/u.test(text.replace(/\{\{[^}]+\}\}/g, '')))
    .map(pattern);
  const wanted = Object.entries(CHECKS)
    .flatMap(([file, code]) =>
      [...code.matchAll(/(?:\bname: |getByText\()(['`])(.+?)\1/g)].map(
        // What the check fills in can be anything too.
        ([, , text]) => ({ file, text: text.replace(/\$\{[^}]+\}/g, 'any') }),
      ),
    )
    .filter(({ text }) => !NOT_OURS.includes(text));

  it('finds them', () => {
    expect(wanted.length).toBeGreaterThan(10);
  });

  it('are texts of the app', () => {
    const gone = wanted.filter(
      ({ text }) => !known.some((one) => one.test(text)),
    );
    expect(gone).toEqual([]);
  });
});
