import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../test/test-utils';
import Notifications from './Notifications';

vi.mock('../services', () => ({
  notificationsApi: {
    getAll: vi.fn(),
    markAllAsRead: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../components/notifications/PendingFollowRequests', () => ({
  default: () => null,
}));

import { notificationsApi } from '../services';

// Notices are created and rendered at the same frozen instant, so the
// relative time never depends on how long the test takes.
const NOW = new Date('2026-11-03T12:00:00.000Z');

const notice = (overrides: Record<string, unknown>) => ({
  id: 'n-1',
  recipientId: 'p-1',
  senderId: 'p-2',
  sender: { username: 'ana', avatar: null },
  read: false,
  createdAt: NOW.toISOString(),
  ...overrides,
});

const show = (items: object[]) =>
  vi.mocked(notificationsApi.getAll).mockResolvedValue({
    data: { data: items },
  } as never);

describe('Notifications written for the reader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says a mention was in a story when it points at one, once per story', async () => {
    const inStory = (id: string, targetId: string) =>
      notice({
        id,
        type: 'MENTION',
        content: 'te ha mencionado en su historia',
        targetType: 'story',
        targetId,
      });
    show([
      inStory('n-1', 's-1'),
      inStory('n-2', 's-2'),
      notice({ id: 'n-3', type: 'MENTION', content: 'en un comentario' }),
    ]);

    renderWithProviders(<Notifications />, { lng: 'es' });

    expect(
      await screen.findAllByText('te ha mencionado en su historia.'),
    ).toHaveLength(2);
    expect(
      screen.getByText('te ha mencionado en un comentario.'),
    ).toBeInTheDocument();
  });

  it('says a mention was in a post when it points at one', async () => {
    show([
      notice({
        id: 'n-4',
        type: 'MENTION',
        content: 'te ha mencionado en una publicación',
        postId: 'p-1',
        targetType: 'post',
        targetId: 'p-1',
      }),
    ]);

    renderWithProviders(<Notifications />, { lng: 'es' });

    expect(
      await screen.findByText('te ha mencionado en una publicación.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('te ha mencionado en un comentario.'),
    ).not.toBeInTheDocument();
  });

  it('shows payment notices, which the server writes in the reader language', async () => {
    show([
      notice({
        type: 'PAYMENT',
        content: 'tu plan Premium se ha renovado por 9,99 €',
      }),
    ]);

    renderWithProviders(<Notifications />, { lng: 'es' });

    expect(
      await screen.findByText('tu plan Premium se ha renovado por 9,99 €'),
    ).toBeInTheDocument();
  });

  it('shows a collaboration invitation in the reader language, with a way to answer it', async () => {
    show([
      notice({
        type: 'COLLAB_INVITE',
        content: 'te ha invitado a colaborar en una publicación',
        postId: 'post-1',
      }),
      notice({
        id: 'n-2',
        type: 'COLLAB_ACCEPTED',
        content: 'ha aceptado colaborar en tu publicación',
        postId: 'post-2',
      }),
    ]);

    renderWithProviders(<Notifications />, { lng: 'es' });

    expect(
      await screen.findByText('te ha invitado a colaborar en una publicación'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('ha aceptado colaborar en tu publicación'),
    ).toBeInTheDocument();
    // Only the invitation asks for an answer.
    expect(
      screen.getByRole('link', { name: 'Ver invitaciones' }),
    ).toHaveAttribute('href', '/accounts/collaborations');
    expect(
      screen.getAllByRole('link', { name: 'Ver invitaciones' }),
    ).toHaveLength(1);
  });

  it.each([
    ['en', 'now'],
    ['es', 'ahora'],
  ] as const)('a fresh notice reads "just now" in %s', async (lng, label) => {
    show([notice({ type: 'FOLLOW', content: '' })]);

    renderWithProviders(<Notifications />, { lng });

    expect(await screen.findByText(label)).toBeInTheDocument();
  });

  it('older notices show the date in the reader language', async () => {
    show([
      notice({
        type: 'FOLLOW',
        content: '',
        createdAt: '2026-03-05T10:00:00.000Z',
      }),
    ]);

    renderWithProviders(<Notifications />, { lng: 'es' });

    expect(await screen.findByText(/5 mar/)).toBeInTheDocument();
  });

  it('a bot label notice links to the bot label appeal', async () => {
    show([
      notice({
        type: 'MODERATION',
        sender: null,
        senderId: null,
        content: 'Tras una revisión del equipo, tu cuenta se ha marcado…',
        targetType: 'account_bot_label',
      }),
    ]);

    const { i18n } = renderWithProviders(<Notifications />);

    expect(
      await screen.findByRole('link', {
        name: i18n!.t('notifications.appeal_cta'),
      }),
    ).toHaveAttribute('href', '/accounts/appeals?targetType=BOT_LABEL');
  });

  it('a rejected promotion notice links to the appeal of that promotion', async () => {
    show([
      notice({
        type: 'MODERATION',
        sender: null,
        senderId: null,
        content: 'Your promotion request was rejected. Reason: Misleading.',
        targetType: 'promotion_rejected',
        targetId: 'promo-1',
      }),
    ]);

    const { i18n } = renderWithProviders(<Notifications />);

    expect(
      await screen.findByRole('link', {
        name: i18n!.t('notifications.appeal_cta'),
      }),
    ).toHaveAttribute(
      'href',
      '/accounts/appeals?targetType=PROMOTION_REJECTION&targetId=promo-1',
    );
  });

  it('a rejected ad notice links to the appeal of that ad, and an approved campaign to none', async () => {
    show([
      notice({
        type: 'MODERATION',
        sender: null,
        senderId: null,
        content: 'Your ad "Shoes" was rejected: it is misleading.',
        targetType: 'ad_rejected',
        targetId: 'ad-1',
      }),
      notice({
        id: 'approved',
        type: 'MODERATION',
        sender: null,
        senderId: null,
        content: 'Your campaign "Spring" was reviewed.',
        targetType: 'ad_campaign_approved',
        targetId: 'campaign-1',
      }),
    ]);

    const { i18n } = renderWithProviders(<Notifications />);

    // One link only: findByRole refuses two.
    expect(
      await screen.findByRole('link', {
        name: i18n!.t('notifications.appeal_cta'),
      }),
    ).toHaveAttribute(
      'href',
      '/accounts/appeals?targetType=AD_REJECTION&targetId=ad-1',
    );
  });

  it('the access to advertising withdrawn links to its appeal, and given back to none', async () => {
    const of = (targetType: string) =>
      notice({
        id: targetType,
        type: 'MODERATION',
        sender: null,
        senderId: null,
        content: 'About your access to advertising.',
        targetType,
        targetId: 'w-1',
      });
    show([of('ad_access_withdrawn'), of('ad_access_restored')]);

    const { i18n } = renderWithProviders(<Notifications />);

    // One link only: findByRole refuses two.
    expect(
      await screen.findByRole('link', {
        name: i18n!.t('notifications.appeal_cta'),
      }),
    ).toHaveAttribute(
      'href',
      '/accounts/appeals?targetType=AD_ACCESS&targetId=w-1',
    );
  });

  it('an approved promotion notice offers nothing to appeal', async () => {
    show([
      notice({
        type: 'MODERATION',
        sender: null,
        senderId: null,
        content: 'Your promotion was approved and is now running.',
        targetType: 'promotion_approved',
        targetId: 'promo-1',
      }),
    ]);

    const { i18n } = renderWithProviders(<Notifications />);

    expect(
      await screen.findByText(
        'Your promotion was approved and is now running.',
        {
          exact: false,
        },
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: i18n!.t('notifications.appeal_cta') }),
    ).not.toBeInTheDocument();
  });

  it('leads from a promotion that is not shown to the list of promotions', async () => {
    const content =
      'Tu promoción no se está mostrando: la publicación ya no está disponible.';
    show([
      notice({
        type: 'PAYMENT',
        senderId: null,
        sender: null,
        content,
        targetType: 'promotion_not_shown',
        targetId: 'promo-1',
      }),
    ]);

    renderWithProviders(<Notifications />, { lng: 'es' });

    expect(await screen.findByText(content)).toBeInTheDocument();
    for (const link of screen.getAllByRole('link', {
      name: 'Ver tus promociones',
    })) {
      expect(link).toHaveAttribute('href', '/creator/ads');
    }
  });

  it('leads from a second step about to be taken off to where it is stopped', async () => {
    const content =
      'La verificación en dos pasos se desactivará el 4 de marzo.';
    show([
      notice({
        type: 'SYSTEM',
        senderId: null,
        sender: null,
        content,
        targetType: 'second_step_reset',
        targetId: 'reset-1',
      }),
    ]);

    renderWithProviders(<Notifications />, { lng: 'es' });

    expect(await screen.findByText(content)).toBeInTheDocument();
    for (const link of screen.getAllByRole('link', {
      name: 'Abrir Seguridad',
    })) {
      expect(link).toHaveAttribute('href', '/accounts/security');
    }
  });

  it('shows an answer of support as coming from Support, with the way to the request', async () => {
    show([
      notice({
        type: 'SYSTEM',
        senderId: null,
        sender: null,
        content: 'ha respondido a tu solicitud «Me han cobrado dos veces»',
        targetType: 'support_ticket',
        targetId: 't-1',
      }),
    ]);

    renderWithProviders(<Notifications />, { lng: 'es' });

    expect(
      await screen.findByText(
        'ha respondido a tu solicitud «Me han cobrado dos veces»',
      ),
    ).toBeInTheDocument();
    const from = screen.getByRole('link', { name: 'Soporte' });
    expect(from).toHaveAttribute('href', '/support/requests/t-1');
    for (const link of screen.getAllByRole('link', {
      name: 'Ver la solicitud',
    })) {
      expect(link).toHaveAttribute('href', '/support/requests/t-1');
    }
    // Nobody unknown: the notice does not come from a profile.
    expect(screen.queryByText('Desconocido')).not.toBeInTheDocument();
    // Nor is its picture described as an unknown person's.
    expect(document.body.innerHTML).not.toContain('Desconocido');
  });
});
