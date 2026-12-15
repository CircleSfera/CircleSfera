import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Prisma sends a case-insensitive filter to Postgres as ILIKE with the value
// unescaped, so `_` and `%` in it match other text (see like-filter.util.ts).
// Every case-insensitive filter in the backend's code is built by the helpers
// of like-filter.util.ts, which escape the value or compare by value (a
// username is looked up with `in`, an equality): this fails when one is
// written by hand again. Specs are not read: they state the filter a call
// sends, and the helpers build that same object for a plain value.

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '..', '..');
const helper = path.join(here, 'like-filter.util.ts');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')
      ? [full]
      : [];
  });
}

// `mode: 'insensitive'` (or "insensitive", or Prisma's QueryMode constant)
// written anywhere: the shape every case-insensitive Prisma filter needs.
const INSENSITIVE = /mode\s*:\s*(['"`]insensitive['"`]|[\w.]*QueryMode\b)/;

describe('case-insensitive filters', () => {
  it('are built only by the helpers that escape _ and %', () => {
    const files = sourceFiles(src);
    expect(files.length).toBeGreaterThan(500);
    expect(files).toContain(helper);

    const handWritten = files
      .filter((file) => file !== helper)
      .flatMap((file) =>
        readFileSync(file, 'utf8')
          .split('\n')
          .flatMap((line, index) =>
            INSENSITIVE.test(line)
              ? [`${path.relative(src, file)}:${index + 1}: ${line.trim()}`]
              : [],
          ),
      );
    expect(handWritten).toEqual([]);
  });

  it('would see one written by hand', () => {
    for (const line of [
      "where: { username: { equals: name, mode: 'insensitive' } },",
      'mode: "insensitive" as const,',
      'mode: Prisma.QueryMode.insensitive,',
    ]) {
      expect(INSENSITIVE.test(line)).toBe(true);
    }
    expect(INSENSITIVE.test("mode: 'default'")).toBe(false);
  });
});
