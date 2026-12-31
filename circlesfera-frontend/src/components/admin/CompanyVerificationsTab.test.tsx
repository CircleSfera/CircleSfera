import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { companyVerificationStaffApi } from '../../services/companyVerification.service';
import { renderWithProviders } from '../../test/test-utils';
import { adminToast } from './adminToast';
import CompanyVerificationsTab from './CompanyVerificationsTab';

vi.mock('../../services/companyVerification.service', () => ({
  companyVerificationStaffApi: {
    queue: vi.fn(),
    document: vi.fn(),
    decide: vi.fn(),
    identityName: vi.fn(),
    number: vi.fn(),
    searchKept: vi.fn(),
    keptNumber: vi.fn(),
    keptDocument: vi.fn(),
  },
}));
vi.mock('./adminToast', () => ({ adminToast: vi.fn() }));

const api = vi.mocked(companyVerificationStaffApi);

const application = (over = {}) => ({
  id: 'app-1',
  status: 'PENDING' as const,
  kind: 'COMPANY' as const,
  legalName: 'Acme SL',
  country: 'ES' as string | null,
  taxId: 'B12345674' as string | null,
  registrationNumber: null as string | null,
  registryDocumentIssuedOn: null as string | null,
  taxIdMasked: false,
  registrationNumberMasked: false,
  domain: 'acme.es',
  viesValid: true,
  viesName: 'ACME SL',
  domainProvedAt: '2026-11-14',
  domainProof: 'DNS' as const,
  emailAddress: 'info@acme.es',
  emailCodeExpiresAt: null,
  emailVerifiedAt: '2026-11-14',
  submittedAt: '2026-11-14T10:00:00Z',
  decidedAt: null,
  documents: [
    {
      id: 'd1',
      fileName: 'cif.pdf',
      contentType: 'application/pdf',
      sizeBytes: 10,
      createdAt: '2026-11-14',
    },
  ],
  profile: {
    id: 'p1',
    username: 'acme',
    accountType: 'BUSINESS',
    verificationLevel: 'BUSINESS',
    user: { identityVerifiedAt: '2026-10-01' },
  },
  ...over,
});

describe('CompanyVerificationsTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.queue.mockResolvedValue({ items: [application()], total: 1 });
    api.decide.mockResolvedValue(application() as never);
  });

  it('shows what staff need to decide: the company, VIES, the domain proof, the address and the identity', async () => {
    const { i18n } = renderWithProviders(<CompanyVerificationsTab />);
    const card = await screen.findByTestId('company-application-app-1');
    expect(card).toHaveTextContent('Acme SL');
    expect(card).toHaveTextContent('@acme');
    expect(card).toHaveTextContent('B12345674');
    expect(card).toHaveTextContent('ACME SL');
    expect(card).toHaveTextContent(
      i18n!.t('admin.company_verifications.proof_DNS'),
    );
    expect(card).toHaveTextContent('info@acme.es');
    // A company is not matched against a person.
    expect(
      screen.queryByRole('button', {
        name: i18n!.t('admin.company_verifications.show_identity_name'),
      }),
    ).not.toBeInTheDocument();
  });

  it('shows the country by name in the app language with its code, the VAT number and the day of the registry document', async () => {
    const toDay = vi.spyOn(Date.prototype, 'toLocaleDateString');
    api.queue.mockResolvedValue({
      items: [
        application({
          legalName: 'Acme GmbH',
          country: 'DE',
          taxId: '123456789',
          registryDocumentIssuedOn: '2026-03-01T00:00:00.000Z',
        }),
      ],
      total: 1,
    });
    const { i18n } = renderWithProviders(<CompanyVerificationsTab />, {
      lng: 'es',
    });
    const card = await screen.findByTestId('company-application-app-1');
    expect(card).toHaveTextContent('Alemania (DE)');
    expect(card).toHaveTextContent(
      `${i18n!.t('admin.company_verifications.tax_id')}123456789`,
    );
    expect(card).toHaveTextContent(
      i18n!.t('admin.company_verifications.registry_issued_on'),
    );
    expect(card).toHaveTextContent('1 mar 2026');
    // A calendar day: read in UTC, so a time zone behind it never shows the
    // day before.
    expect(toDay).toHaveBeenCalledWith(
      'es',
      expect.objectContaining({ timeZone: 'UTC' }),
    );
    toDay.mockRestore();
  });

  it('outside the EU shows the tax or registration number, and says VIES was not asked', async () => {
    api.queue.mockResolvedValue({
      items: [
        application({
          legalName: 'Acme Inc',
          country: 'US',
          taxId: null,
          registrationNumber: '123456789',
          registryDocumentIssuedOn: '2026-11-30T00:00:00.000Z',
          viesValid: null,
          viesName: null,
        }),
      ],
      total: 1,
    });
    const { i18n } = renderWithProviders(<CompanyVerificationsTab />);
    const card = await screen.findByTestId('company-application-app-1');
    expect(card).toHaveTextContent('United States (US)');
    expect(card).toHaveTextContent(
      `${i18n!.t('admin.company_verifications.registration_number')}123456789`,
    );
    expect(card).not.toHaveTextContent(
      i18n!.t('admin.company_verifications.tax_id'),
    );
    expect(card).toHaveTextContent('Nov 30, 2026');
    expect(card).toHaveTextContent(
      i18n!.t('admin.company_verifications.vies_not_asked'),
    );
    expect(card).not.toHaveTextContent(
      i18n!.t('admin.company_verifications.vies_unknown'),
    );
  });

  it('a sole trader who gave no number reads so; an application from before the country was asked is Spanish', async () => {
    api.queue.mockResolvedValue({
      items: [
        application({
          id: 'app-1',
          kind: 'SOLE_TRADER',
          country: 'IT',
          taxId: null,
          domain: null,
          viesValid: null,
        }),
        application({ id: 'app-2', country: null }),
      ],
      total: 2,
    });
    const { i18n } = renderWithProviders(<CompanyVerificationsTab />);
    const sole = await screen.findByTestId('company-application-app-1');
    expect(sole).toHaveTextContent('Italy (IT)');
    expect(sole).toHaveTextContent(
      `${i18n!.t('admin.company_verifications.tax_id')}${i18n!.t('admin.company_verifications.number_none')}`,
    );
    expect(sole).toHaveTextContent(
      i18n!.t('admin.company_verifications.vies_not_asked'),
    );
    // No registry document day given: no row for it.
    expect(sole).not.toHaveTextContent(
      i18n!.t('admin.company_verifications.registry_issued_on'),
    );
    const old = screen.getByTestId('company-application-app-2');
    expect(old).toHaveTextContent('Spain (ES)');
    expect(old).toHaveTextContent('B12345674');
  });

  it('a sole trader’s VAT number shows its last 4 characters, and in full only when asked', async () => {
    api.queue.mockResolvedValue({
      items: [
        application({
          kind: 'SOLE_TRADER',
          legalName: 'Ana Ruiz',
          country: 'ES',
          taxId: '••••678Z',
          taxIdMasked: true,
          domain: null,
        }),
      ],
      total: 1,
    });
    api.number
      .mockRejectedValueOnce(new Error('x'))
      .mockResolvedValueOnce({ taxId: '12345678Z', registrationNumber: null });
    const { i18n } = renderWithProviders(<CompanyVerificationsTab />);
    const card = await screen.findByTestId('company-application-app-1');
    // Every sole trader's number is masked, not only those that hold an
    // identity number: the label says why without claiming one.
    expect(card).toHaveTextContent('••••678Z · personal data');
    expect(api.number).not.toHaveBeenCalled();
    const show = screen.getByRole('button', {
      name: i18n!.t('admin.company_verifications.show_tax_id'),
    });

    // A failed reading says so and keeps it masked.
    fireEvent.click(show);
    await waitFor(() =>
      expect(adminToast).toHaveBeenCalledWith(
        i18n!.t('admin.company_verifications.tax_id_failed'),
        'error',
      ),
    );
    expect(card).not.toHaveTextContent('12345678Z');

    fireEvent.click(show);
    await waitFor(() => expect(card).toHaveTextContent('12345678Z'));
    expect(api.number).toHaveBeenCalledWith('app-1');
    expect(card).not.toHaveTextContent(
      i18n!.t('admin.company_verifications.tax_id_masked'),
    );
    expect(
      screen.queryByRole('button', {
        name: i18n!.t('admin.company_verifications.show_tax_id'),
      }),
    ).not.toBeInTheDocument();
  });

  it('a sole trader’s tax or registration number outside the EU shows its last 4 characters, and in full only when asked', async () => {
    api.queue.mockResolvedValue({
      items: [
        application({
          kind: 'SOLE_TRADER',
          legalName: 'Asha Rao',
          country: 'IN',
          taxId: null,
          registrationNumber: '••••234F',
          registrationNumberMasked: true,
          registryDocumentIssuedOn: '2026-11-30T00:00:00.000Z',
          domain: null,
          viesValid: null,
          viesName: null,
        }),
      ],
      total: 1,
    });
    api.number
      .mockRejectedValueOnce(new Error('x'))
      .mockResolvedValueOnce({ taxId: null, registrationNumber: 'ABCPE1234F' });
    const { i18n } = renderWithProviders(<CompanyVerificationsTab />);
    const card = await screen.findByTestId('company-application-app-1');
    expect(card).toHaveTextContent(
      `${i18n!.t('admin.company_verifications.registration_number')}••••234F · personal data`,
    );
    expect(api.number).not.toHaveBeenCalled();
    // The button names the number it shows, not a VAT number.
    expect(
      screen.queryByRole('button', {
        name: i18n!.t('admin.company_verifications.show_tax_id'),
      }),
    ).not.toBeInTheDocument();
    const show = screen.getByRole('button', {
      name: i18n!.t('admin.company_verifications.show_registration_number'),
    });

    // A failed reading says so and keeps it masked.
    fireEvent.click(show);
    await waitFor(() =>
      expect(adminToast).toHaveBeenCalledWith(
        i18n!.t('admin.company_verifications.registration_number_failed'),
        'error',
      ),
    );
    expect(card).not.toHaveTextContent('ABCPE1234F');

    fireEvent.click(show);
    await waitFor(() => expect(card).toHaveTextContent('ABCPE1234F'));
    expect(api.number).toHaveBeenCalledWith('app-1');
    expect(card).not.toHaveTextContent(
      i18n!.t('admin.company_verifications.tax_id_masked'),
    );
    expect(
      screen.queryByRole('button', {
        name: i18n!.t('admin.company_verifications.show_registration_number'),
      }),
    ).not.toBeInTheDocument();
  });

  it('labels in Spanish the button that shows a masked registration number', async () => {
    api.queue.mockResolvedValue({
      items: [
        application({
          kind: 'SOLE_TRADER',
          country: 'IN',
          taxId: null,
          registrationNumber: '••••234F',
          registrationNumberMasked: true,
          domain: null,
        }),
      ],
      total: 1,
    });
    renderWithProviders(<CompanyVerificationsTab />, { lng: 'es' });
    const card = await screen.findByTestId('company-application-app-1');
    expect(card).toHaveTextContent('••••234F · dato personal');
    expect(
      screen.getByRole('button', {
        name: 'Ver número fiscal o de registro completo',
      }),
    ).toBeInTheDocument();
  });

  it('says in Spanish that a sole trader’s masked number is personal data', async () => {
    api.queue.mockResolvedValue({
      items: [
        application({
          kind: 'SOLE_TRADER',
          taxId: '••••678Z',
          taxIdMasked: true,
          domain: null,
        }),
      ],
      total: 1,
    });
    renderWithProviders(<CompanyVerificationsTab />, { lng: 'es' });
    const card = await screen.findByTestId('company-application-app-1');
    expect(card).toHaveTextContent('••••678Z · dato personal');
    expect(card).not.toHaveTextContent('número de identidad');
  });

  it('a number shown in full has nothing to ask for', async () => {
    const { i18n } = renderWithProviders(<CompanyVerificationsTab />);
    await screen.findByTestId('company-application-app-1');
    expect(
      screen.queryByRole('button', {
        name: i18n!.t('admin.company_verifications.show_tax_id'),
      }),
    ).not.toBeInTheDocument();
  });

  it('reads the verified name of a sole trader only when asked, and says when there is none or it fails', async () => {
    api.queue.mockResolvedValue({
      items: [application({ kind: 'SOLE_TRADER', domain: null })],
      total: 1,
    });
    api.identityName
      .mockResolvedValueOnce({ name: { firstName: 'Ana', lastName: 'Ruiz' } })
      .mockResolvedValueOnce({ name: null })
      .mockRejectedValueOnce(new Error('x'));
    const ask = (label: string) =>
      fireEvent.click(screen.getByRole('button', { name: label }));
    const first = renderWithProviders(<CompanyVerificationsTab />);
    const label = first.i18n!.t(
      'admin.company_verifications.show_identity_name',
    );
    await screen.findByTestId('company-application-app-1');
    expect(api.identityName).not.toHaveBeenCalled();
    ask(label);
    expect(await screen.findByText('Ana Ruiz')).toBeInTheDocument();
    first.unmount();

    const second = renderWithProviders(<CompanyVerificationsTab />);
    await screen.findByTestId('company-application-app-1');
    ask(label);
    expect(
      await screen.findByText(
        first.i18n!.t('admin.company_verifications.identity_name_none'),
      ),
    ).toBeInTheDocument();
    second.unmount();

    renderWithProviders(<CompanyVerificationsTab />);
    await screen.findByTestId('company-application-app-1');
    ask(label);
    await waitFor(() =>
      expect(adminToast).toHaveBeenCalledWith(
        first.i18n!.t('admin.company_verifications.identity_name_failed'),
        'error',
      ),
    );
  });

  it('approves, and says the documents are kept', async () => {
    const { i18n } = renderWithProviders(<CompanyVerificationsTab />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: i18n!.t('admin.company_verifications.approve'),
      }),
    );
    await waitFor(() =>
      expect(api.decide).toHaveBeenCalledWith('app-1', { approve: true }),
    );
    expect(adminToast).toHaveBeenCalledWith(
      i18n!.t('admin.company_verifications.approved'),
      'success',
    );
  });

  it.each([
    [[], 'approved_without_documents'],
    [['d1'], 'approved_some_documents'],
    [['d1', 'd2'], 'approved'],
  ])('of two documents the approval kept %j: %s', async (ids, message) => {
    const holding = (kept: string[]) =>
      application({ documents: kept.map((id) => ({ id, fileName: id })) });
    api.queue.mockResolvedValue({
      items: [holding(['d1', 'd2'])],
      total: 1,
    } as never);
    api.decide.mockResolvedValue(holding(ids) as never);
    const { i18n } = renderWithProviders(<CompanyVerificationsTab />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: i18n!.t('admin.company_verifications.approve'),
      }),
    );
    await waitFor(() =>
      expect(adminToast).toHaveBeenCalledWith(
        i18n!.t(`admin.company_verifications.${message}`),
        'success',
      ),
    );
  });

  it('rejects with a reason and a note, or goes back', async () => {
    const { i18n } = renderWithProviders(<CompanyVerificationsTab />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: i18n!.t('admin.company_verifications.reject'),
      }),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('admin.company_verifications.cancel'),
      }),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('admin.company_verifications.reject'),
      }),
    );
    fireEvent.change(
      screen.getByLabelText(i18n!.t('admin.company_verifications.reason')),
      { target: { value: 'NAME_NOT_IDENTITY' } },
    );
    fireEvent.change(
      screen.getByLabelText(i18n!.t('admin.company_verifications.note')),
      { target: { value: ' Use the 036. ' } },
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('admin.company_verifications.confirm_reject'),
      }),
    );
    await waitFor(() =>
      expect(api.decide).toHaveBeenCalledWith('app-1', {
        approve: false,
        reason: 'NAME_NOT_IDENTITY',
        note: 'Use the 036.',
      }),
    );
  });

  it('opens the tab during the click, fills it once the document arrives, and says when it cannot', async () => {
    api.document.mockResolvedValueOnce(new Blob(['%PDF']));
    URL.createObjectURL = vi.fn(() => 'blob:doc');
    URL.revokeObjectURL = vi.fn();
    const tab = { opener: {}, location: { href: '' }, close: vi.fn() };
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(tab as never);
    renderWithProviders(<CompanyVerificationsTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'cif.pdf' }));
    expect(openSpy).toHaveBeenCalledWith('', '_blank');
    await waitFor(() => expect(tab.location.href).toBe('blob:doc'));
    expect(tab.opener).toBeNull();
    expect(api.document).toHaveBeenCalledWith('app-1', 'd1');

    // A download that fails closes the tab it took.
    api.document.mockRejectedValueOnce(new Error('x'));
    fireEvent.click(screen.getByRole('button', { name: 'cif.pdf' }));
    await waitFor(() => expect(tab.close).toHaveBeenCalled());
    expect(adminToast).toHaveBeenCalledWith(expect.any(String), 'error');

    // A blocked tab is said, without downloading.
    openSpy.mockReturnValueOnce(null);
    api.document.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'cif.pdf' }));
    expect(api.document).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it('a failed decision says so, and a sole trader without a domain or VIES answer reads plainly', async () => {
    api.queue.mockResolvedValue({
      items: [
        application({
          kind: 'SOLE_TRADER',
          domain: null,
          viesValid: null,
          profile: {
            id: 'p1',
            username: 'ana',
            accountType: 'BUSINESS',
            verificationLevel: 'BUSINESS',
            user: null,
          },
        }),
      ],
      total: 1,
    });
    api.decide.mockRejectedValueOnce(new Error('x'));
    const { i18n } = renderWithProviders(<CompanyVerificationsTab />);
    const card = await screen.findByTestId('company-application-app-1');
    expect(card).toHaveTextContent(
      i18n!.t('admin.company_verifications.no_domain'),
    );
    expect(card).toHaveTextContent(
      i18n!.t('admin.company_verifications.vies_unknown'),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('admin.company_verifications.approve'),
      }),
    );
    await waitFor(() =>
      expect(adminToast).toHaveBeenCalledWith(
        i18n!.t('admin.company_verifications.decide_failed'),
        'error',
      ),
    );
  });

  it('says to staff, not to the company, that an application was already decided', async () => {
    api.queue.mockResolvedValue({ items: [application({})], total: 1 });
    api.decide.mockRejectedValueOnce({
      status: 409,
      data: { errorCode: 'COMPANY_VERIFICATION_LOCKED' },
    });
    const { i18n } = renderWithProviders(<CompanyVerificationsTab />);
    await screen.findByTestId('company-application-app-1');
    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('admin.company_verifications.approve'),
      }),
    );

    await waitFor(() =>
      expect(adminToast).toHaveBeenCalledWith(
        'This application no longer waits for a decision. Reload the page.',
        'error',
      ),
    );
  });

  it('says when nothing waits, and when the queue cannot be read', async () => {
    api.queue.mockResolvedValueOnce({ items: [], total: 0 });
    const { i18n, unmount } = renderWithProviders(<CompanyVerificationsTab />);
    expect(
      await screen.findAllByText(
        i18n!.t('admin.company_verifications.empty_title'),
      ),
    ).not.toHaveLength(0);
    unmount();
    api.queue.mockRejectedValueOnce(new Error('x'));
    renderWithProviders(<CompanyVerificationsTab />);
    expect(
      await screen.findByText(
        i18n!.t('admin.company_verifications.load_failed'),
      ),
    ).toBeInTheDocument();
  });
});
