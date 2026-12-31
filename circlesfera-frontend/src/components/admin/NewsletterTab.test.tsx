import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { adminApi } from '../../services/admin.service';
import { renderWithProviders } from '../../test/test-utils';
import NewsletterTab from './NewsletterTab';

vi.mock('../../services/admin.service', () => ({
  adminApi: {
    sendBroadcast: vi.fn(),
    stopBroadcast: vi.fn(),
    getBroadcastRecipients: vi.fn(),
    sendBroadcastTest: vi.fn(),
    getBroadcastHistory: vi.fn(),
  },
}));

beforeEach(() => vi.clearAllMocks());

describe('NewsletterTab', () => {
  const onToast = vi.fn();
  const fill = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(new RegExp(label)), {
      target: { value },
    });
  const send = () => screen.getByRole('button', { name: 'Send to everyone' });
  const sent = (data: unknown[], page = 1, totalPages = 1) => ({
    data: {
      data,
      meta: { total: data.length, page, limit: 10, totalPages },
    },
  });

  beforeEach(() => {
    vi.mocked(adminApi.getBroadcastRecipients).mockResolvedValue({
      data: { count: 1240, aDay: 150 },
    } as never);
    vi.mocked(adminApi.getBroadcastHistory).mockResolvedValue(
      sent([]) as never,
    );
  });

  const starts = (({ id }: { id: string }) =>
    Promise.resolve({ data: { id, recipients: 1240 } })) as never;

  const fillRequired = () => {
    fill('Email subject', 'News');
    fill('Message title', 'A new feature');
    fill('Message content', 'It is here.');
  };

  it.each([
    [
      'the subject',
      () => {
        fill('Message title', 'T');
        fill('Message content', 'C');
      },
    ],
    [
      'the title',
      () => {
        fill('Email subject', 'S');
        fill('Message content', 'C');
      },
    ],
    [
      'the content',
      () => {
        fill('Email subject', 'S');
        fill('Message title', 'T');
      },
    ],
  ])('asks for %s before anything is sent', (_what, fillRest) => {
    renderWithProviders(<NewsletterTab onToast={onToast} />);
    fillRest();

    fireEvent.click(send());

    expect(onToast).toHaveBeenCalledWith(
      'Please complete the required fields',
      'error',
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(adminApi.sendBroadcast).not.toHaveBeenCalled();
  });

  it('asks again before writing to every account, and sends nothing when the answer is no', async () => {
    renderWithProviders(<NewsletterTab onToast={onToast} />);
    fillRequired();
    await screen.findByText(/^It reaches 1,240 people:/);

    fireEvent.click(send());
    const dialog = await screen.findByRole('dialog');
    // The question says how many people will get it.
    expect(
      within(dialog).getByText(/e-mailed to 1,240 people/),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(adminApi.sendBroadcast).not.toHaveBeenCalled();
  });

  it('says how many people it reaches, and one person as one', async () => {
    const { unmount } = renderWithProviders(
      <NewsletterTab onToast={onToast} />,
    );
    expect(
      await screen.findByText(/^It reaches 1,240 people:/),
    ).toBeInTheDocument();
    unmount();

    vi.mocked(adminApi.getBroadcastRecipients).mockResolvedValue({
      data: { count: 1 },
    } as never);
    renderWithProviders(<NewsletterTab onToast={onToast} />);
    expect(
      await screen.findByText(/^It reaches 1 person:/),
    ).toBeInTheDocument();
  });

  it('sends a test of the message only to the person who asks, and says where', async () => {
    vi.mocked(adminApi.sendBroadcastTest).mockResolvedValue({
      data: { sentTo: 'ana@staff.test' },
    } as never);
    renderWithProviders(<NewsletterTab onToast={onToast} />);
    const test = screen.getByRole('button', { name: 'Send me a test' });

    fireEvent.click(test);
    expect(onToast).toHaveBeenCalledWith(
      'Please complete the required fields',
      'error',
    );
    expect(adminApi.sendBroadcastTest).not.toHaveBeenCalled();

    fillRequired();
    fireEvent.click(test);

    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(
        'Test sent to ana@staff.test',
        'success',
      ),
    );
    // No button was written: none is sent, not an empty one.
    expect(adminApi.sendBroadcastTest).toHaveBeenCalledWith({
      subject: 'News',
      title: 'A new feature',
      content: 'It is here.',
    });
    expect(adminApi.sendBroadcast).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Email subject/)).toHaveValue('News');
  });

  it('says so when the test could not be sent', async () => {
    vi.mocked(adminApi.sendBroadcastTest).mockRejectedValue(new Error('no'));
    renderWithProviders(<NewsletterTab onToast={onToast} />);
    fillRequired();

    fireEvent.click(screen.getByRole('button', { name: 'Send me a test' }));

    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(
        'The test could not be sent',
        'error',
      ),
    );
  });

  it('lists what was sent, and says when nothing was', async () => {
    const { unmount } = renderWithProviders(
      <NewsletterTab onToast={onToast} />,
    );
    expect(
      await screen.findByText('Nothing has been sent yet'),
    ).toBeInTheDocument();
    unmount();

    vi.mocked(adminApi.getBroadcastHistory).mockResolvedValue(
      sent([
        {
          id: 'b2',
          subject: 'Spring news',
          status: 'SENT',
          recipients: 1203,
          sent: 1200,
          sentBy: 'Ana Staff',
          audience: ['es', 'paying', 'a code not known'],
          createdAt: '2026-03-10T11:00:00Z',
        },
        {
          id: 'b1',
          subject: 'An older one',
          status: 'STOPPED',
          recipients: 40,
          sent: 7,
          sentBy: null,
          audience: [],
          createdAt: '2026-01-02T11:00:00Z',
        },
      ]) as never,
    );
    renderWithProviders(<NewsletterTab onToast={onToast} />);

    const row = (await screen.findByText('Spring news')).closest(
      '[data-admin-row]',
    ) as HTMLElement;
    expect(row).toHaveTextContent('1,200 of 1,203 emails');
    expect(within(row).getByText('Sent')).toBeInTheDocument();
    expect(row).toHaveTextContent('Ana Staff');
    // Who it was for, in words; a code with no word is not shown.
    expect(row).toHaveTextContent('Spanish');
    expect(row).toHaveTextContent('With a plan');
    expect(row).not.toHaveTextContent('a code not known');
    const older = screen
      .getByText('An older one')
      .closest('[data-admin-row]') as HTMLElement;
    expect(older).toHaveTextContent('7 of 40 emails');
    expect(within(older).getByText('Stopped')).toBeInTheDocument();
    // Neither is going out any more.
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  it('stops one that is going out, once confirmed', async () => {
    const going = {
      id: 'b3',
      subject: 'With a mistake',
      status: 'SENDING',
      recipients: 400,
      sent: 150,
      sentBy: null,
      audience: [],
      createdAt: '2026-03-10T11:00:00Z',
    };
    vi.mocked(adminApi.getBroadcastHistory).mockResolvedValue(
      sent([going]) as never,
    );
    vi.mocked(adminApi.stopBroadcast).mockResolvedValueOnce({} as never);
    renderWithProviders(<NewsletterTab onToast={onToast} />);
    const stop = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
      const dialog = await screen.findByRole('dialog');
      expect(dialog).toHaveTextContent('It will go out to nobody else, except');
      return within(dialog);
    };

    fireEvent.click((await stop()).getByRole('button', { name: 'Cancel' }));
    expect(adminApi.stopBroadcast).not.toHaveBeenCalled();

    fireEvent.click((await stop()).getByRole('button', { name: 'Stop' }));
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith('Newsletter stopped', 'success'),
    );
    expect(adminApi.stopBroadcast).toHaveBeenCalledWith('b3');
    await waitFor(() =>
      expect(adminApi.getBroadcastHistory).toHaveBeenCalledTimes(2),
    );

    // It ended meanwhile: the reason is said and the list read again.
    vi.mocked(adminApi.stopBroadcast).mockRejectedValueOnce({
      status: 409,
      data: { errorCode: 'NEWSLETTER_NOT_SENDING' },
    });
    fireEvent.click((await stop()).getByRole('button', { name: 'Stop' }));
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(
        'That newsletter is no longer going out.',
        'error',
      ),
    );
    await waitFor(() =>
      expect(adminApi.getBroadcastHistory).toHaveBeenCalledTimes(3),
    );
  });

  it('says how many days it takes when it does not go out in one', async () => {
    renderWithProviders(<NewsletterTab onToast={onToast} />);
    await screen.findByText(
      /It will take at least 9 days to go out, after the ones/,
    );
    fillRequired();
    fireEvent.click(send());
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      /e-mailed to 1,240 people\. About 150 go out a day/,
    );
  });

  it('counts and sends to the audience chosen, and to everyone again once it is cleared', async () => {
    vi.mocked(adminApi.sendBroadcast).mockImplementation(starts);
    vi.mocked(adminApi.getBroadcastRecipients).mockImplementation(
      (audience = {}) =>
        Promise.resolve({
          data: {
            count: audience.locale || audience.plan ? 85 : 1240,
            aDay: 150,
          },
        }) as never,
    );
    renderWithProviders(<NewsletterTab onToast={onToast} />);
    await screen.findByText(/^It reaches 1,240 people:/);
    expect(adminApi.getBroadcastRecipients).toHaveBeenLastCalledWith({});

    fireEvent.change(screen.getByLabelText('Language'), {
      target: { value: 'es' },
    });
    fireEvent.change(screen.getByLabelText('Plan'), {
      target: { value: 'paying' },
    });

    // The number is the one of the audience, not of everyone.
    const reach = await screen.findByText(/^It reaches 85 people:/);
    expect(reach).not.toHaveTextContent('days');
    expect(adminApi.getBroadcastRecipients).toHaveBeenLastCalledWith({
      locale: 'es',
      plan: 'paying',
    });
    fillRequired();
    fireEvent.click(
      screen.getByRole('button', { name: 'Send to this audience' }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/e-mailed to 85 people/)).toBeVisible();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(adminApi.sendBroadcast).toHaveBeenCalledWith({
        id: expect.any(String),
        subject: 'News',
        title: 'A new feature',
        content: 'It is here.',
        locale: 'es',
        plan: 'paying',
      }),
    );

    fireEvent.change(screen.getByLabelText('Language'), {
      target: { value: '' },
    });
    fireEvent.change(screen.getByLabelText('Plan'), { target: { value: '' } });
    await screen.findByText(/^It reaches 1,240 people:/);
    expect(adminApi.getBroadcastRecipients).toHaveBeenLastCalledWith({});
    expect(send()).toBeInTheDocument();
  });

  it('says so when one that says the same was already going out', async () => {
    vi.mocked(adminApi.sendBroadcast).mockResolvedValue({
      data: { id: 'the-one-before', recipients: 1240 },
    } as never);
    renderWithProviders(<NewsletterTab onToast={onToast} />);
    fillRequired();
    fireEvent.click(send());
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Send',
      }),
    );
    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(
        expect.stringMatching(/already going out .* no other was started/),
        'success',
      ),
    );
  });

  it('reads the list of sends again once a message is sent', async () => {
    vi.mocked(adminApi.sendBroadcast).mockImplementation(starts);
    renderWithProviders(<NewsletterTab onToast={onToast} />);
    await screen.findByText('Nothing has been sent yet');
    expect(adminApi.getBroadcastHistory).toHaveBeenCalledTimes(1);
    fillRequired();

    fireEvent.click(send());
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Send',
      }),
    );

    await waitFor(() =>
      expect(adminApi.getBroadcastHistory).toHaveBeenCalledTimes(2),
    );
  });

  it('sends the message once confirmed, says so and empties the form', async () => {
    vi.mocked(adminApi.sendBroadcast).mockImplementation(starts);
    renderWithProviders(<NewsletterTab onToast={onToast} />);
    fillRequired();
    fill('Button text', 'See it');
    fill('Button address', 'https://circlesfera.com/new');

    fireEvent.click(send());
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Send',
      }),
    );

    await waitFor(() =>
      expect(onToast).toHaveBeenCalledWith(
        'The newsletter has started to go out',
        'success',
      ),
    );
    expect(adminApi.sendBroadcast).toHaveBeenCalledWith({
      id: expect.any(String),
      subject: 'News',
      title: 'A new feature',
      content: 'It is here.',
      buttonText: 'See it',
      buttonUrl: 'https://circlesfera.com/new',
    });
    expect(screen.getByLabelText(/Email subject/)).toHaveValue('');
    expect(send()).toBeEnabled();
  });

  it.each([
    ['was refused', { status: 400 }, 'Failed to send newsletter'],
    ['failed half-way', { status: 502 }, /it will not start another one/],
    [
      'had no answer',
      { isNetworkError: true },
      /it will not start another one/,
    ],
  ])(
    'keeps what was written and says so when the message %s',
    async (_, failure, text) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.mocked(adminApi.sendBroadcast).mockRejectedValue(failure);
      renderWithProviders(<NewsletterTab onToast={onToast} />);
      fillRequired();

      fireEvent.click(send());
      fireEvent.click(
        within(await screen.findByRole('dialog')).getByRole('button', {
          name: 'Send',
        }),
      );

      await waitFor(() =>
        expect(onToast).toHaveBeenCalledWith(
          expect.stringMatching(text),
          'error',
        ),
      );
      expect(screen.getByLabelText(/Email subject/)).toHaveValue('News');
    },
  );

  it('is the same newsletter when sent again as it was, and another once changed or sent', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(adminApi.sendBroadcast)
      .mockRejectedValueOnce({ isNetworkError: true })
      .mockRejectedValueOnce({ isNetworkError: true })
      .mockImplementation(starts);
    renderWithProviders(<NewsletterTab onToast={onToast} />);
    const sendIt = async (times: number) => {
      fireEvent.click(send());
      fireEvent.click(
        within(await screen.findByRole('dialog')).getByRole('button', {
          name: 'Send',
        }),
      );
      await waitFor(() => expect(onToast).toHaveBeenCalledTimes(times));
      return vi.mocked(adminApi.sendBroadcast).mock.lastCall?.[0].id;
    };

    fillRequired();
    const first = await sendIt(1);
    expect(await sendIt(2)).toBe(first);
    fill('Email subject', 'Other news');
    const changed = await sendIt(3);
    expect(changed).not.toBe(first);
    fillRequired();
    fill('Email subject', 'Other news');
    expect(await sendIt(4)).not.toBe(changed);
  });

  it('is the same newsletter when its audience was changed and put back', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(adminApi.sendBroadcast).mockRejectedValue({
      isNetworkError: true,
    });
    renderWithProviders(<NewsletterTab onToast={onToast} />);
    const choose = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    const sendIt = async (times: number) => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Send to this audience' }),
      );
      fireEvent.click(
        within(await screen.findByRole('dialog')).getByRole('button', {
          name: 'Send',
        }),
      );
      await waitFor(() => expect(onToast).toHaveBeenCalledTimes(times));
      return vi.mocked(adminApi.sendBroadcast).mock.lastCall?.[0].id;
    };

    fillRequired();
    choose('Language', 'es');
    choose('Plan', 'paying');
    const first = await sendIt(1);
    choose('Language', 'en');
    choose('Language', 'es');
    expect(await sendIt(2)).toBe(first);
  });

  it('says it is sending and takes no second press meanwhile', async () => {
    vi.mocked(adminApi.sendBroadcast).mockReturnValue(new Promise(() => {}));
    renderWithProviders(<NewsletterTab onToast={onToast} />);
    fillRequired();

    fireEvent.click(send());
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Send',
      }),
    );

    expect(
      await screen.findByRole('button', { name: 'Sending...' }),
    ).toBeDisabled();
  });

  it('shows the message as it will arrive, with its button only when it has text and address', () => {
    renderWithProviders(<NewsletterTab onToast={onToast} />);

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.getByText('Subject: (No subject)')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Email Title' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Your message content will appear here...'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Content' }));
    fillRequired();
    fill('Button text', 'See it');
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.getByText('Subject: News')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'A new feature' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('See it')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Content' }));
    fill('Button address', 'https://circlesfera.com/new');
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.getByText('See it')).toBeInTheDocument();
  });
});
