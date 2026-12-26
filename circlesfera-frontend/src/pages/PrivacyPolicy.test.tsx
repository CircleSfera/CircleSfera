import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../locales/en.json';
import es from '../locales/es.json';
import { renderWithProviders } from '../test/test-utils';
import PrivacyPolicy from './PrivacyPolicy';

const SECTION_COUNT = 9;

describe('PrivacyPolicy', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // The approved wording, in force from the legal texts of 27 December 2026.
  const ES_SEARCH_ENGINES =
    'Lo que es público también puede verse fuera de CircleSfera. Si tu perfil es público y tienes 18 años o más, los buscadores pueden mostrar tu nombre, tu nombre de usuario, tu biografía y tu foto; si es un perfil de creador o de empresa, también tus fotos y vídeos públicos, salvo que lo desactives en Ajustes > Privacidad. Un enlace a tu perfil o a una publicación pública que se comparta fuera de CircleSfera muestra una tarjeta con la imagen, el autor y el comienzo del texto.';

  it('says what search engines and shared links show, in the approved words', () => {
    expect(es.legal.privacy.sections.s5_search_engines).toBe(ES_SEARCH_ENGINES);
    expect(en.legal.privacy.sections.s5_search_engines).toBe(
      'What is public can also be seen outside CircleSfera. If your profile is public and you are 18 or over, search engines may show your name, your username, your bio and your photo; if it is a creator or business profile, also your public photos and videos, unless you turn this off in Settings > Privacy. A link to your profile or to a public post that is shared outside CircleSfera shows a card with the image, the author and the beginning of the text.',
    );
  });

  it('before 27 December 2026 announces it at the end of section 5, under the day it applies from', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-26T23:59:00Z'));
    renderWithProviders(<PrivacyPolicy />, { lng: 'es' });

    expect(
      await screen.findByText('Desde el 27 de diciembre de 2026:'),
    ).toBeInTheDocument();
    expect(screen.getByText(ES_SEARCH_ENGINES)).toBeInTheDocument();
  });

  it('from 27 December 2026 it is part of section 5, with no announcement', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-27T00:00:00Z'));
    renderWithProviders(<PrivacyPolicy />, { lng: 'es' });

    expect(await screen.findByText(ES_SEARCH_ENGINES)).toBeInTheDocument();
    expect(screen.queryByText(/^Desde el /)).not.toBeInTheDocument();
  });

  it('shows every section of the policy', async () => {
    const { i18n } = renderWithProviders(<PrivacyPolicy />);

    for (let i = 1; i <= SECTION_COUNT; i++) {
      expect(
        (
          await screen.findAllByText(
            // The page shows the number of a section apart from its title.
            i18n!
              .t(`legal.privacy.sections.s${i}_title`)
              .replace(/^\d+\.\s*/, ''),
          )
        ).length,
      ).toBeGreaterThan(0);
    }
  });

  it.each([
    ['es', es],
    ['en', en],
  ])(
    'the %s policy has no unfilled placeholders and covers automated decisions',
    (_lang, locale) => {
      const sections = locale.legal.privacy.sections as Record<string, string>;
      const text = Object.values(sections).join('\n');

      // A title and a text per section, and the search-engines paragraph of
      // section 5.
      expect(Object.keys(sections)).toHaveLength(SECTION_COUNT * 2 + 1);
      expect(text).not.toMatch(/\[[^\]]+\]|\{\{/);
      expect(text).toMatch(/72/);
      expect(text).toContain('legal@circlesfera.com');
    },
  );

  // There are no founding creators: nothing speaks of a free year, nor of an
  // IP address sent to Stripe for its VAT. The only IP address section 5
  // names is the one GIPHY receives when the device loads a GIF. Section 5
  // also says what Stripe does not see in its review.
  it('says nothing of founding creators, and what Stripe does not see in its review', () => {
    const { s2_content: esData, s5_content: esShared } =
      es.legal.privacy.sections;
    const { s2_content: enData, s5_content: enShared } =
      en.legal.privacy.sections;

    expect(esData).toContain(
      '• Pagos: si compras un plan o una promoción, los identificadores de Stripe y el historial de pagos. Los datos de tu tarjeta los gestiona Stripe; nosotros no los vemos.\n• Verificación de identidad:',
    );
    expect(`${esData}\n${esShared}`).not.toMatch(/creador fundador|año gratis/);
    expect(esShared).toContain(
      'para cumplir sus obligaciones como proveedor de pagos. En esa revisión no ve tu correo ni tus mensajes. No vendemos tus datos.',
    );
    expect(esShared.match(/dirección IP/g)).toEqual(['dirección IP']);
    expect(esShared).toContain(
      'tu dispositivo carga cada GIF directamente de GIPHY, que recibe tu dirección IP.',
    );

    expect(enData).toContain(
      'Your card details are handled by Stripe; we never see them.\n• Identity verification:',
    );
    expect(`${enData}\n${enShared}`).not.toMatch(/founding creator|free year/);
    expect(enShared).toContain(
      'In that review it does not see your email or your messages.',
    );
    expect(enShared.match(/IP address/g)).toEqual(['IP address']);
    expect(enShared).toContain(
      'your device loads each GIF directly from GIPHY, which receives your IP address.',
    );
  });

  // The approved wording of what a support request sent without an account
  // keeps: every field the form stores.
  it('says what a support request without an account keeps, and why', () => {
    expect(es.legal.privacy.sections.s2_content).toContain(
      '\n• Soporte sin cuenta: si nos escribes desde el formulario de soporte sin entrar, el correo que nos das, tu mensaje con su asunto y categoría, y el idioma de la app desde la que escribes, solo para responderte.',
    );
    expect(en.legal.privacy.sections.s2_content).toContain(
      '\n• Support without an account: if you write to us from the support form without signing in, the email address you give us, your message with its subject and category, and the language of the app you write from, only to answer you.',
    );
  });

  // The approved wording: what is kept of the Waitlist, and the ways out.
  it('says what the Waitlist keeps, and how to leave it', () => {
    const esText = es.legal.privacy.sections;
    const enText = en.legal.privacy.sections;

    expect(esText.s2_content).toContain(
      '\n• Waitlist: si te apuntas, tu correo, el idioma de la app, la fecha y cuándo te avisamos.',
    );
    expect(esText.s3_content).toContain(
      'Puedes retirarlo cuando quieras con el enlace para salir que lleva cada correo o escribiendo a legal@circlesfera.com.',
    );
    expect(enText.s2_content).toContain(
      '\n• Waitlist: if you join it, your email address, the language of the app, the date and when we told you.',
    );
    expect(enText.s3_content).toContain(
      'You can withdraw it at any time with the link to leave in each email or by writing to legal@circlesfera.com.',
    );
  });

  // The approved texts: what the code keeps, for how long
  // (stored-files, removed-content erasure, live recordings, maintenance).
  it('says how long deleted and removed content, recordings, story views and read notifications are kept', () => {
    const esKept = es.legal.privacy.sections.s6_content;
    const enKept = en.legal.privacy.sections.s6_content;

    for (const line of [
      '• Publicaciones e historias que borras: 30 días en Eliminado recientemente',
      '• Contenido retirado por moderación: 6 meses, sin que nadie lo vea',
      '• Grabaciones de directos que no publicas, con la parte de los invitados: 30 días desde que acaba el directo. Si nuestro equipo cortó el directo, 6 meses',
      'Quién vio cada historia se guarda mientras exista la historia.',
      '• Actividad, visualizaciones de publicaciones y búsquedas: 90 días.',
      '• Notificaciones que ya has leído: 90 días desde que llegan.',
      'Denuncias y apelaciones resueltas, y solicitudes de soporte cerradas: 2 años. Registro de las acciones de nuestro equipo: 2 años.',
    ]) {
      expect(esKept).toContain(line);
    }
    for (const line of [
      '• Posts and stories you delete: 30 days in Recently deleted',
      '• Content removed by moderation: 6 months, shown to nobody',
      "• Recordings of lives you do not publish, guests' part included: 30 days after the live ends. If our team ended the live, 6 months",
      'Who saw each story is kept while the story exists.',
      '• Activity, post views and searches: 90 days.',
      '• Notifications you have read: 90 days after they arrive.',
      "Resolved reports and appeals, and closed support requests: 2 years. Record of our team's actions: 2 years.",
    ]) {
      expect(enKept).toContain(line);
    }
    // Story views are not erased after 90 days: the old line said so.
    expect(esKept).not.toContain('• Actividad, visualizaciones y búsquedas');
    expect(enKept).not.toContain('• Activity, views and searches');
  });

  it('says what company verification keeps, why, and for how long', () => {
    const {
      s2_content: esData,
      s3_content: esWhy,
      s6_content: esKept,
    } = es.legal.privacy.sections;
    const {
      s2_content: enData,
      s3_content: enWhy,
      s6_content: enKept,
    } = en.legal.privacy.sections;

    expect(esData).toContain(
      '• Verificación de empresa: si la pides para un perfil Business, el nombre legal, el país, el número fiscal o de registro (guardado cifrado)',
    );
    expect(esWhy).toContain(
      '• Verificar que un perfil Business es de una empresa real y poder demostrarlo ante una reclamación: interés legítimo.',
    );
    expect(esKept).toContain(
      '• Verificación de empresa: borradores, 30 días. Solicitudes rechazadas o retiradas, 12 meses desde que se deciden; sus documentos se borran al decidir. Las aprobadas, con sus documentos, mientras la verificación siga vigente y 12 meses después de que termine o de que elimines la cuenta',
    );
    expect(enData).toContain(
      '• Company verification: if you ask for it for a Business profile, the legal name, the country, the tax or registration number (stored encrypted)',
    );
    expect(enWhy).toContain(
      '• To verify that a Business profile belongs to a real company and to be able to prove it if there is a claim: legitimate interest.',
    );
    expect(enKept).toContain(
      '• Company verification: drafts, 30 days. Rejected or withdrawn applications, 12 months after the decision; their documents are deleted when it is made. Approved ones, with their documents, while the verification stands and for 12 months after it ends or after you delete the account',
    );
  });

  it('names every party data goes to, and the newsletter with its basis', () => {
    const esShared = es.legal.privacy.sections.s5_content;
    const enShared = en.legal.privacy.sections.s5_content;

    for (const party of [
      'Apple (avisos en la app de iOS: el aviso, nunca el texto de tus mensajes)',
      'Slack (avisos internos a nuestro equipo y consultas de soporte sobre una cuenta: nombre de usuario, estado y fechas)',
      // Whoever receives a GIF loads it from GIPHY too.
      'Si envías o recibes GIF en los mensajes',
      'comprobamos el número de IVA de las empresas de la Unión Europea en el sistema VIES de la Comisión Europea',
      'con un acceso de solo lectura que termina en una fecha fijada',
    ]) {
      expect(esShared).toContain(party);
    }
    for (const party of [
      'Apple (notifications in the iOS app: the notice, never the text of your messages)',
      'Slack (internal alerts to our team and support lookups of an account: username, status and dates)',
      'If you send or receive GIFs in messages',
      "we check the VAT number of companies in the European Union in the European Commission's VIES system",
      'with read-only access that ends on a set date',
    ]) {
      expect(enShared).toContain(party);
    }
    expect(es.legal.privacy.sections.s3_content).toContain(
      '• Enviarte la newsletter de CircleSfera, que solo habla de CircleSfera: interés legítimo',
    );
    expect(en.legal.privacy.sections.s3_content).toContain(
      '• To send you the CircleSfera newsletter, which is only about CircleSfera: legitimate interest',
    );
    expect(es.legal.privacy.sections.s2_content).toContain(
      'Stripe comprueba tu documento y un selfie. Nosotros guardamos que estás verificado, la fecha de nacimiento del documento y el identificador de la verificación en Stripe.',
    );
    expect(en.legal.privacy.sections.s2_content).toContain(
      'Stripe checks your document and a selfie. We keep that you are verified, the date of birth on the document and the identifier of the verification at Stripe.',
    );
  });
});
