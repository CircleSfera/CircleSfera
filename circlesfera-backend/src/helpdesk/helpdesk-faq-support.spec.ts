import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The help article "How do I contact support?" was seeded saying that the
// requests of anyone on a paid plan are answered first. Support answers
// first only a requester on a plan that includes `priority_support`
// (PlanServiceLevel), and Verified and the Edits Studio Pro add-on are paid
// plans without it. A later migration rewrites its Spanish and English texts
// to name the plans that have it.
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), 'utf8');
const migration = read(
  '../../prisma/migrations/20270106090000_helpdesk_faq_support/migration.sql',
);
const seeded = read(
  '../../prisma/migrations/20261009170000_helpdesk_faq_articles/migration.sql',
);
const updates = new Map(
  migration
    // A statement ends at a semicolon that ends its line; the texts have
    // semicolons of their own.
    .split(/;\s*$/m)
    .map((s) => s.replace(/^--.*$/gm, '').trim())
    .filter(Boolean)
    .map((sql) => {
      expect(sql).toMatch(/^UPDATE "helpdesk_article_texts"/);
      const id = /WHERE "id" = '([^']+)'/.exec(sql)?.[1] ?? '';
      const body = /\$t\$(.*?)\$t\$/s.exec(sql)?.[1] ?? '';
      const guard = /"body" LIKE '(%.*?%)'/.exec(sql)?.[1] ?? '';
      return [id, { body, guard, sql }] as const;
    }),
);
const text = (id: string) => updates.get(id)?.body ?? '';

// The plans of the catalog whose features include priority support, read
// from the catalog itself so a change of plans makes this spec fail.
const catalog = read('../../scripts/plan-catalog.ts');
const plans = [
  ...catalog.matchAll(/name: '([^']+)',[\s\S]*?features: \[([^\]]*)\]/g),
].map(([, name, features]) => ({
  name,
  priority: features.includes("'priority_support'"),
}));

describe('the help article on contacting support names the plans answered first', () => {
  it('reads the plans of the catalog', () => {
    expect(plans.map((plan) => plan.name)).toEqual([
      'Verified',
      'Premium',
      'Elite Creator',
      'Business',
      'Edits Studio Pro',
    ]);
  });

  it('rewrites the two texts of that article and nothing else', () => {
    expect([...updates.keys()].sort()).toEqual([
      'hda_faq_support_en',
      'hda_faq_support_es',
    ]);
    for (const { sql } of updates.values()) {
      expect(sql).not.toMatch(/"title"/);
    }
  });

  it('only rewrites a text that still says the seeded claim', () => {
    const es = updates.get('hda_faq_support_es')?.guard ?? '';
    const en = updates.get('hda_faq_support_en')?.guard ?? '';
    expect(es).toBe('%un plan de pago se responden antes%');
    expect(en).toBe('%on a paid plan are answered first%');
    // The guards match what was seeded, so the rewrite takes place.
    expect(seeded).toContain(es.slice(1, -1));
    expect(seeded).toContain(en.slice(1, -1));
  });

  it('names every plan with priority support and no other', () => {
    for (const plan of plans) {
      for (const id of ['hda_faq_support_es', 'hda_faq_support_en']) {
        if (plan.priority) expect(text(id)).toContain(plan.name);
        else expect(text(id)).not.toContain(plan.name);
      }
    }
    expect(text('hda_faq_support_es')).not.toMatch(/plan de pago/);
    expect(text('hda_faq_support_en')).not.toMatch(/paid plan/);
  });

  it('still says that every request is answered', () => {
    expect(text('hda_faq_support_es')).toContain(
      'Atendemos todas las solicitudes',
    );
    expect(text('hda_faq_support_en')).toContain('We answer every request');
  });
});
