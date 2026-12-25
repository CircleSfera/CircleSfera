import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../locales/en.json';
import es from '../../locales/es.json';
import CommunityGuidelines from '../../pages/CommunityGuidelines';
import PrivacyPolicy from '../../pages/PrivacyPolicy';
import TermsOfService from '../../pages/TermsOfService';
import { renderWithProviders } from '../../test/test-utils';

type Words = Record<string, string>;
const PAGES = {
  privacy: PrivacyPolicy,
  terms: TermsOfService,
  community: CommunityGuidelines,
} as const;
const NAMES = Object.keys(PAGES) as (keyof typeof PAGES)[];

const textOf = (element: Element | null | undefined) =>
  element?.textContent ?? '';

/** The section of the page with this number, counted from 1. */
const section = (container: HTMLElement, key: string) =>
  container.querySelectorAll<HTMLElement>('section[id]')[
    Number(key.slice(1)) - 1
  ];

describe('a change of the texts people accept', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(NAMES)(
    'until the day, %s keeps its words and says under the day what changes',
    async (name) => {
      vi.setSystemTime(new Date('2027-01-19T23:59:00Z'));
      const Page = PAGES[name];
      const { container } = renderWithProviders(<Page />, { lng: 'es' });
      await screen.findByRole('heading', { level: 1 });

      const sections = es.legal[name].sections as Words;
      const changes = es.legal[name].changes as Words;
      for (const [key, change] of Object.entries(changes)) {
        const drawn = section(container, key);
        expect(textOf(drawn)).toContain(sections[`${key}_content`]);
        const day = within(drawn).getByText('Desde el 20 de enero de 2027:');
        expect(textOf(day.nextElementSibling)).toBe(change);
      }
      expect(screen.getAllByText(/^Desde el 20 de enero/)).toHaveLength(
        Object.keys(changes).length,
      );
    },
  );

  it.each(NAMES)(
    'from the day on, %s shows its new words and announces nothing',
    async (name) => {
      vi.setSystemTime(new Date('2027-01-20T00:00:00Z'));
      const Page = PAGES[name];
      const { container } = renderWithProviders(<Page />);
      await screen.findByRole('heading', { level: 1 });

      const { sections, next } = en.legal[name] as {
        sections: Words;
        next: Words;
      };
      for (const key of Object.keys(sections)) {
        const [number, part] = key.split('_');
        const words = next[key] ?? sections[key];
        expect(textOf(section(container, number))).toContain(
          part === 'title' ? words.replace(/^\d+\. /, '') : words,
        );
      }
      expect(screen.queryByText(/^From /)).not.toBeInTheDocument();
    },
  );

  // What is announced is what will apply: nothing else changes on the day,
  // and nothing changes unannounced.
  it.each([
    ['es', es.legal],
    ['en', en.legal],
  ] as const)('announces every change of the texts, in %s', (_lng, legal) => {
    for (const name of NAMES) {
      const { sections, next, changes } = legal[name] as {
        sections: Words;
        next: Words;
        changes: Words;
      };
      const changed = Object.keys(next)
        .filter((key) => key.endsWith('_content'))
        .map((key) => key.replace('_content', ''));
      expect(Object.keys(changes)).toEqual(changed);

      for (const number of changed) {
        const before = sections[`${number}_content`];
        const after = next[`${number}_content`];
        expect(after).not.toBe(before);
        for (const line of changes[number].split('\n')) {
          expect(after).toContain(line);
          expect(before).not.toContain(line);
        }
      }
    }
  });

  it('is the wording that was approved', () => {
    const { privacy, terms, community } = es.legal;
    expect(privacy.next.s2_content).toBe(
      `${privacy.sections.s2_content}\n• Publicidad: si tienes 18 años o más, tu elección sobre los anuncios, con su fecha y el texto que viste; los intereses que elijas en Ajustes → Anuncios; y los anunciantes que ocultes. De cada publicación guardamos el tema del que trata, de una lista cerrada; no lo mostramos a nadie.`,
    );
    expect(privacy.next.s3_content).toBe(
      `${privacy.sections.s3_content}\n• Mostrarte anuncios según el tema de lo que estás viendo, tu país y los intereses que tú eliges: interés legítimo en financiar un servicio gratuito. No usamos para esto tu actividad en otras webs o apps. Puedes oponerte cuando quieras en Ajustes → Anuncios: entonces elegimos tus anuncios sin usar nada de eso. Nunca usamos datos sensibles, y no mostramos anuncios a menores de 18 años ni a cuentas sin fecha de nacimiento. Los anuncios te salen en el idioma que usas en la app, también si te opones.\n• Saber si los anuncios molestan: a una pequeña parte de las personas de 18 años o más, elegida al azar, no le mostramos publicidad durante un tiempo, y comparamos cuántas personas vuelven a la app con anuncios y sin ellos. Interés legítimo en que la publicidad no empeore el servicio. No cambia nada más de tu cuenta.`,
    );
    expect(privacy.next.s5_content).toBe(
      privacy.sections.s5_content
        .replace(
          'OpenAI (moderación y funciones de búsqueda y accesibilidad)',
          'OpenAI (moderación; funciones de búsqueda y accesibilidad; y saber de qué tema trata cada publicación, para elegir anuncios)',
        )
        .replace(
          'No vendemos tus datos.',
          'No vendemos tus datos. Los anunciantes no reciben tus datos: solo totales, nunca quién eres.',
        ),
    );
    expect(privacy.next.s6_content).toBe(
      `${privacy.sections.s6_content}\n• Tu elección sobre los anuncios: mientras tengas la cuenta. Si la borras, guardamos bloqueada durante 3 años solo la prueba de lo que elegiste, por si una autoridad o un juez la pide.\n• Intereses: hasta que los quites o borres la cuenta.\n• Tema de cada publicación: mientras exista la publicación.\n• Tu grupo en la prueba de los anuncios y si volviste a la app: 90 días. Después solo quedan los totales, sin saber de quién son.\n• Anunciantes que ocultas: hasta que los quites de la lista o borres la cuenta.`,
    );
    expect(privacy.next.s7_content).toBe(
      privacy.sections.s7_content.replace(
        'eliminar tu cuenta.',
        'eliminar tu cuenta. Puedes cambiar tu elección sobre los anuncios y tus intereses en Ajustes → Anuncios. Tu cuenta funciona igual con cualquier respuesta.',
      ),
    );
    expect(terms.next.s2_content).toBe(
      terms.sections.s2_content.replace(
        'crea promociones',
        'crea promociones y campañas de anuncios',
      ),
    );
    expect(terms.next.s7_content).toBe(
      terms.sections.s7_content.replace(
        'Los únicos pagos en CircleSfera son los de sus propios planes y promociones',
        'Los únicos pagos en CircleSfera son los de sus propios planes, promociones y campañas de anuncios',
      ),
    );
    expect(terms.next.s8_content).toBe(
      `${terms.sections.s8_content} Las campañas de anuncios de las empresas se rigen por las Condiciones de publicidad.`,
    );
    expect(community.next).toEqual({
      s6_title: '6. Promociones y anuncios',
      s6_content:
        'Las promociones y los anuncios cumplen las mismas normas que el resto del contenido. No se permiten las ofertas engañosas. Los anuncios de empresas cumplen además las Condiciones de publicidad.',
    });
  });
});
