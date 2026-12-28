import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The help articles that name plans name the ones on sale. Their texts were
// written by earlier migrations; the last one rewrites them.
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), 'utf8');
const migration = (name: string) =>
  read(`../../prisma/migrations/${name}/migration.sql`);
const bodies = (sql: string) =>
  sql
    // A statement ends at a semicolon that ends its line; the texts have
    // semicolons of their own.
    .split(/;\s*$/m)
    .map((s) => s.replace(/^--.*$/gm, '').trim())
    .filter((s) => s.startsWith('UPDATE "helpdesk_article_texts"'))
    .map((s) => ({
      id: /WHERE "id" = '([^']+)'/.exec(s)?.[1] ?? '',
      body: /"body" = \$t\$(.*?)\$t\$/s.exec(s)?.[1] ?? '',
      guard: /"body" LIKE '([^']+)'/.exec(s)?.[1] ?? '',
    }));

const today = bodies(migration('20270212090000_helpdesk_faq_plans_on_sale'));
const before = new Map(
  [
    ...bodies(migration('20270105090000_helpdesk_faq_today')),
    ...bodies(migration('20270106090000_helpdesk_faq_support')),
  ].map(({ id, body }) => [id, body]),
);

// The plans of the catalog, read from it so that a change of plans makes this
// spec fail.
const catalog = read('../../scripts/plan-catalog.ts');
const plans = [
  ...catalog.matchAll(/name: '([^']+)',[\s\S]*?features: \[([^\]]*)\]/g),
].map(([, name, features]) => ({
  name,
  priority: features.includes("'priority_support'"),
}));

describe('the help articles name the plans on sale', () => {
  it('reads the plans of the catalog', () => {
    expect(plans).toEqual([
      { name: 'Plus', priority: false },
      { name: 'Creator', priority: true },
      { name: 'Business', priority: true },
    ]);
  });

  it('rewrites the eight texts that name plans and nothing else', () => {
    expect(today.map(({ id }) => id).sort()).toEqual([
      'hda_faq_free_en',
      'hda_faq_free_es',
      'hda_faq_plans_en',
      'hda_faq_plans_es',
      'hda_faq_support_en',
      'hda_faq_support_es',
      'hda_faq_verify_en',
      'hda_faq_verify_es',
    ]);
  });

  it.each(today)(
    '$id is rewritten only while it says what it said',
    ({ id, guard }) => {
      // The guard matches the text there today, so the rewrite takes place.
      const said = before.get(id) ?? '';
      expect(said).toContain(guard.replace(/^%|%$/g, ''));
    },
  );

  it.each(today)(
    '$id names the plans on sale and none of the former',
    ({ id, body }) => {
      expect(body).not.toMatch(/Verified|Premium|Elite|Studio Pro/);
      for (const plan of plans) {
        // The support article names only the plans answered first.
        if (id.includes('support') && !plan.priority) {
          expect(body).not.toContain(plan.name);
        } else {
          expect(body).toContain(plan.name);
        }
      }
    },
  );
});
