import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Four help articles were seeded saying what is no longer true: that the
// person chooses what they see (replaced by the promise of BD-037), that
// creators earn money through CircleSfera (removed by BD-026), and a list of
// badge plans without Verified. A later migration rewrites their Spanish and
// English texts.
const migration = readFileSync(
  new URL(
    '../../prisma/migrations/20270105090000_helpdesk_faq_today/migration.sql',
    import.meta.url,
  ),
  'utf8',
);
const updates = new Map(
  migration
    .split(';')
    .map((s) => s.replace(/^--.*$/gm, '').trim())
    .filter(Boolean)
    .map((sql) => {
      expect(sql).toMatch(/^UPDATE "helpdesk_article_texts"/);
      const id = /WHERE "id" = '([^']+)'/.exec(sql)?.[1] ?? '';
      const body = /\$t\$(.*?)\$t\$/s.exec(sql)?.[1] ?? '';
      const guard = /"body" LIKE '(%?.*?%)'/.exec(sql)?.[1] ?? '';
      const title = /"title" = \$t\$(.*?)\$t\$/s.exec(sql)?.[1];
      return [id, { body, guard, title }] as const;
    }),
);
const text = (id: string) => updates.get(id)?.body ?? '';

describe('the help articles say what is true today', () => {
  it('rewrites the eight texts of those four articles and nothing else', () => {
    expect([...updates.keys()].sort()).toEqual([
      'hda_faq_control_en',
      'hda_faq_control_es',
      'hda_faq_free_en',
      'hda_faq_free_es',
      'hda_faq_plans_en',
      'hda_faq_plans_es',
      'hda_faq_verify_en',
      'hda_faq_verify_es',
    ]);
  });

  it('only rewrites a text that still says the old claim', () => {
    expect(updates.get('hda_faq_control_es')?.guard).toBe(
      '%Tú eliges qué ves%',
    );
    expect(updates.get('hda_faq_control_en')?.guard).toBe(
      '%You choose what you see%',
    );
    expect(updates.get('hda_faq_free_es')?.guard).toBe(
      '%para que los creadores ganen dinero%',
    );
    expect(updates.get('hda_faq_free_en')?.guard).toBe(
      '%for creators to earn money%',
    );
    expect(updates.get('hda_faq_verify_es')?.guard).toBe('%para ganar dinero%');
    expect(updates.get('hda_faq_verify_en')?.guard).toBe('%to earn money%');
    // The plans text began with Premium, without Verified.
    expect(updates.get('hda_faq_plans_es')?.guard).toBe(
      'Premium, Elite Creator y Business son%',
    );
    expect(updates.get('hda_faq_plans_en')?.guard).toBe(
      'Premium, Elite Creator and Business are%',
    );
  });

  it('names Verified with the other plans that give a badge, as the plan catalog does', () => {
    expect(text('hda_faq_plans_es')).toMatch(
      /^Verified, Premium, Elite Creator y Business son /,
    );
    expect(text('hda_faq_plans_en')).toMatch(
      /^Verified, Premium, Elite Creator and Business are /,
    );
  });

  it('says the promise and no longer that the person chooses what they see (BD-037)', () => {
    expect(text('hda_faq_control_es')).toContain(
      'siempre sabes por qué lo ves',
    );
    expect(text('hda_faq_control_en')).toContain(
      'you always know why you see it',
    );
    expect(text('hda_faq_control_es')).not.toMatch(/eliges qué ves/i);
    expect(text('hda_faq_control_en')).not.toMatch(/choose what you see/i);
  });

  it('no longer asks "Do I control what I see?", which its "Yes" would answer', () => {
    expect(updates.get('hda_faq_control_es')?.title).toBe(
      '¿Sé por qué veo lo que veo?',
    );
    expect(updates.get('hda_faq_control_en')?.title).toBe(
      'Do I know why I see what I see?',
    );
    for (const id of updates.keys()) {
      if (!id.startsWith('hda_faq_control_')) {
        expect(updates.get(id)?.title).toBeUndefined();
      }
    }
  });

  it('no longer says anyone earns money through CircleSfera (BD-026)', () => {
    for (const id of [
      'hda_faq_free_es',
      'hda_faq_free_en',
      'hda_faq_verify_es',
      'hda_faq_verify_en',
    ]) {
      expect(text(id)).not.toMatch(/ganar|ganen|dinero|earn|money|creador/i);
    }
  });

  it('says that only an adult pays and that a badge plan needs a verified identity (PD-076)', () => {
    expect(text('hda_faq_free_es')).toContain('18 años o más');
    expect(text('hda_faq_free_en')).toContain('18 or older');
    for (const plan of ['Verified', 'Premium', 'Elite Creator', 'Business']) {
      expect(text('hda_faq_verify_es')).toContain(plan);
      expect(text('hda_faq_verify_en')).toContain(plan);
    }
  });
});
