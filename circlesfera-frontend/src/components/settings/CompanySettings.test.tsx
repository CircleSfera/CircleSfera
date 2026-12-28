import { fireEvent, screen, waitFor } from '@testing-library/react';
import { toast } from 'react-hot-toast';
import type { MockInstance } from 'vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type CompanyApplication,
  companyVerificationApi,
} from '../../services/companyVerification.service';
import { useAuthStore } from '../../stores/authStore';
import { renderWithProviders } from '../../test/test-utils';
import CompanySettings from './CompanySettings';

vi.mock('../../services/companyVerification.service', () => ({
  companyVerificationApi: {
    status: vi.fn(),
    saveDetails: vi.fn(),
    checkDomain: vi.fn(),
    sendEmailCode: vi.fn(),
    confirmEmailCode: vi.fn(),
    addDocument: vi.fn(),
    removeDocument: vi.fn(),
    submit: vi.fn(),
    withdraw: vi.fn(),
  },
}));
vi.mock('react-hot-toast', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));
const identity = vi.hoisted(() => ({ prompt: vi.fn() }));
vi.mock('../../utils/identityVerification', () => ({
  promptIdentityVerification: identity.prompt,
}));

const api = vi.mocked(companyVerificationApi);

// The server as the screen sees it: what a change answers is what the
// status says next, since the screen asks again after every change.
let current: unknown = null;
const serveStatus = (value: unknown) => {
  current = value;
  api.status.mockImplementation(async () => current as never);
};
function answers<T extends (...args: never[]) => Promise<unknown>>(
  fn: MockInstance<T>,
  value: Awaited<ReturnType<T>>,
) {
  fn.mockImplementation((async () => {
    current = value;
    return value;
  }) as never);
}

const application = (
  over: Partial<CompanyApplication> = {},
): CompanyApplication => ({
  id: 'app-1',
  status: 'DRAFT',
  kind: 'COMPANY',
  legalName: 'Acme SL',
  country: 'ES',
  taxId: 'B12345674',
  registrationNumber: null,
  registryDocumentIssuedOn: null,
  domain: 'acme.es',
  viesValid: true,
  domainProvedAt: null,
  emailAddress: null,
  emailCodeExpiresAt: null,
  emailVerifiedAt: null,
  submittedAt: null,
  decidedAt: null,
  documents: [],
  ...over,
});

const view = (over: object = {}) => ({
  isOwner: true,
  onBusinessPlan: true,
  identityVerified: true,
  dnsRecord: 'circlesfera-verification=tok',
  metaTag: '<meta name="circlesfera-verification" content="tok">',
  application: null,
  ...over,
});

// Chooses the country the company is registered in, which opens the rest.
const chooseCountry = async (label: string, code: string) =>
  fireEvent.change(await screen.findByLabelText(label), {
    target: { value: code },
  });
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('CompanySettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({
      profile: { id: 'p1', accountType: 'BUSINESS' } as never,
    });
  });

  it('tells a profile that is not a Business one, without asking the server', async () => {
    useAuthStore.setState({
      profile: { id: 'p1', accountType: 'CREATOR' } as never,
    });
    const { i18n } = renderWithProviders(<CompanySettings />);
    expect(
      screen.getByText(i18n!.t('settings.company.business_only')),
    ).toBeInTheDocument();
    expect(api.status).not.toHaveBeenCalled();
  });

  it('sends to the plans without the Business plan, and to the identity check without one', async () => {
    api.status.mockResolvedValueOnce(view({ onBusinessPlan: false }));
    const { i18n, unmount } = renderWithProviders(<CompanySettings />);
    expect(
      await screen.findByRole('link', {
        name: i18n!.t('settings.company.see_plans'),
      }),
    ).toHaveAttribute('href', '/pricing');
    unmount();

    api.status.mockResolvedValueOnce(view({ identityVerified: false }));
    renderWithProviders(<CompanySettings />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: i18n!.t('settings.company.verify_identity'),
      }),
    );
    expect(identity.prompt).toHaveBeenCalled();
  });

  it('says when it could not load, with a way to try again', async () => {
    api.status.mockRejectedValueOnce(new Error('down'));
    const { i18n } = renderWithProviders(<CompanySettings />);
    expect(
      await screen.findByText(i18n!.t('settings.company.error_title')),
    ).toBeInTheDocument();
  });

  it('starts an application with the company details, cleaned', async () => {
    serveStatus(view());
    answers(api.saveDetails, view({ application: application() }));
    const { i18n } = renderWithProviders(<CompanySettings />);
    await chooseCountry(i18n!.t('settings.company.country'), 'ES');

    fireEvent.change(
      await screen.findByLabelText(i18n!.t('settings.company.legal_name')),
      { target: { value: ' Acme SL ' } },
    );
    fireEvent.change(
      screen.getByLabelText(i18n!.t('settings.company.tax_id_company')),
      { target: { value: 'B12345674' } },
    );
    fireEvent.change(
      screen.getByLabelText(i18n!.t('settings.company.domain')),
      { target: { value: ' acme.es ' } },
    );
    fireEvent.click(
      screen.getByRole('button', { name: i18n!.t('settings.company.start') }),
    );
    await waitFor(() =>
      expect(api.saveDetails).toHaveBeenCalledWith({
        kind: 'COMPANY',
        legalName: 'Acme SL',
        country: 'ES',
        taxId: 'B12345674',
        registrationNumber: null,
        registryDocumentIssuedOn: null,
        domain: 'acme.es',
      }),
    );
    expect(await screen.findByTestId('company-draft')).toBeInTheDocument();
  });

  it('a sole trader may leave the domain out', async () => {
    serveStatus(view());
    answers(api.saveDetails, view());
    const { i18n } = renderWithProviders(<CompanySettings />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: i18n!.t('settings.company.kinds.SOLE_TRADER'),
      }),
    );
    await chooseCountry(i18n!.t('settings.company.country'), 'ES');
    fireEvent.change(
      screen.getByLabelText(i18n!.t('settings.company.legal_name')),
      { target: { value: 'Ana Ruiz' } },
    );
    fireEvent.change(
      screen.getByLabelText(i18n!.t('settings.company.tax_id_person')),
      { target: { value: '12345678Z' } },
    );
    fireEvent.click(
      screen.getByRole('button', { name: i18n!.t('settings.company.start') }),
    );
    await waitFor(() =>
      expect(api.saveDetails).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'SOLE_TRADER', domain: null }),
      ),
    );
  });

  it('asks a company elsewhere in the EU for its VAT number, and no date', async () => {
    serveStatus(view());
    answers(api.saveDetails, view());
    const { i18n } = renderWithProviders(<CompanySettings />);
    const t = i18n!.t;
    // Nothing else is asked until the country is known.
    expect(
      await screen.findByLabelText(t('settings.company.country')),
    ).toHaveValue('');
    expect(
      screen.queryByLabelText(t('settings.company.legal_name')),
    ).toBeNull();

    await chooseCountry(t('settings.company.country'), 'GR');
    const number = screen.getByLabelText(t('settings.company.vat_number'));
    expect(number).toBeRequired();
    // The prefix of Greece in the EU register, not its country code.
    expect(number).toHaveAttribute(
      'placeholder',
      t('settings.company.vat_number_example', { prefix: 'EL' }),
    );
    expect(
      screen.queryByLabelText(t('settings.company.registry_date')),
    ).toBeNull();
    type(t('settings.company.legal_name'), 'Acme AE');
    type(t('settings.company.vat_number'), ' EL123456789 ');
    type(t('settings.company.domain'), 'acme.gr');
    fireEvent.click(
      screen.getByRole('button', { name: t('settings.company.start') }),
    );
    await waitFor(() =>
      expect(api.saveDetails).toHaveBeenCalledWith({
        kind: 'COMPANY',
        legalName: 'Acme AE',
        country: 'GR',
        taxId: 'EL123456789',
        registrationNumber: null,
        registryDocumentIssuedOn: null,
        domain: 'acme.gr',
      }),
    );
  });

  it('asks outside the EU for the number and the day of a recent document', async () => {
    vi.useFakeTimers({
      toFake: ['Date'],
      now: new Date('2026-12-23T10:00:00Z'),
    });
    try {
      serveStatus(view());
      answers(api.saveDetails, view());
      const { i18n } = renderWithProviders(<CompanySettings />);
      const t = i18n!.t;
      await chooseCountry(t('settings.company.country'), 'MX');
      const day = screen.getByLabelText(t('settings.company.registry_date'));
      expect(day).toBeRequired();
      expect(day).toHaveAttribute('min', '2025-12-23');
      expect(day).toHaveAttribute('max', '2026-12-23');
      type(t('settings.company.legal_name'), 'Acme SA');
      type(t('settings.company.registration_number'), 'ABC-010203-XY1');
      type(t('settings.company.registry_date'), '2026-10-01');
      type(t('settings.company.domain'), 'acme.mx');
      fireEvent.click(
        screen.getByRole('button', { name: t('settings.company.start') }),
      );
      await waitFor(() =>
        expect(api.saveDetails).toHaveBeenCalledWith({
          kind: 'COMPANY',
          legalName: 'Acme SA',
          country: 'MX',
          taxId: null,
          registrationNumber: 'ABC-010203-XY1',
          registryDocumentIssuedOn: '2026-10-01',
          domain: 'acme.mx',
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('a sole trader outside Spain may leave the number out, and is told not to give an identity number', async () => {
    serveStatus(view());
    answers(api.saveDetails, view());
    const { i18n } = renderWithProviders(<CompanySettings />);
    const t = i18n!.t;
    fireEvent.click(
      await screen.findByRole('button', {
        name: t('settings.company.kinds.SOLE_TRADER'),
      }),
    );
    await chooseCountry(t('settings.company.country'), 'FR');
    const number = screen.getByLabelText(
      t('settings.company.vat_number_optional'),
    );
    expect(number).not.toBeRequired();
    expect(number).toHaveAccessibleDescription(
      t('settings.company.vat_number_hint'),
    );
    type(t('settings.company.legal_name'), 'Ana Ruiz');
    fireEvent.click(
      screen.getByRole('button', { name: t('settings.company.start') }),
    );
    await waitFor(() =>
      expect(api.saveDetails).toHaveBeenCalledWith(
        expect.objectContaining({ country: 'FR', taxId: null }),
      ),
    );
  });

  it('keeps the country, number and day of an application when it is changed', async () => {
    const mexican = application({
      legalName: 'Acme SA',
      country: 'MX',
      taxId: null,
      registrationNumber: 'ABC010203XY1',
      registryDocumentIssuedOn: '2026-10-01T00:00:00.000Z',
      domain: 'acme.mx',
    });
    serveStatus(view({ application: mexican }));
    answers(api.saveDetails, view({ application: mexican }));
    const { i18n } = renderWithProviders(<CompanySettings />);
    const t = i18n!.t;
    const draft = await screen.findByTestId('company-draft');
    expect(draft).toHaveTextContent('Mexico · ABC010203XY1');
    // The documents asked for are those of the country.
    expect(draft).toHaveTextContent(
      t('settings.company.documents.world.COMPANY', { months: 12 }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: t('settings.company.edit') }),
    );
    type(t('settings.company.legal_name'), 'Acme SA de CV');
    fireEvent.submit(screen.getByTestId('company-details'));
    await waitFor(() =>
      expect(api.saveDetails).toHaveBeenCalledWith({
        kind: 'COMPANY',
        legalName: 'Acme SA de CV',
        country: 'MX',
        taxId: null,
        registrationNumber: 'ABC010203XY1',
        registryDocumentIssuedOn: '2026-10-01',
        domain: 'acme.mx',
      }),
    );
  });

  it('warns a sole trader outside the EU about their identity number', async () => {
    serveStatus(view());
    const { i18n } = renderWithProviders(<CompanySettings />);
    const t = i18n!.t;
    fireEvent.click(
      await screen.findByRole('button', {
        name: t('settings.company.kinds.SOLE_TRADER'),
      }),
    );
    await chooseCountry(t('settings.company.country'), 'US');
    expect(
      screen.getByLabelText(t('settings.company.registration_number_optional')),
    ).toHaveAccessibleDescription(t('settings.company.number_hint'));
  });

  it('takes an application made before the country was asked as Spanish', async () => {
    serveStatus(view({ application: application({ country: null }) }));
    answers(api.saveDetails, view());
    const { i18n } = renderWithProviders(<CompanySettings />);
    const t = i18n!.t;
    fireEvent.click(
      await screen.findByRole('button', { name: t('settings.company.edit') }),
    );
    expect(screen.getByLabelText(t('settings.company.country'))).toHaveValue(
      'ES',
    );
    fireEvent.click(
      screen.getByRole('button', { name: t('settings.company.save') }),
    );
    await waitFor(() =>
      expect(api.saveDetails).toHaveBeenCalledWith(
        expect.objectContaining({ country: 'ES', taxId: 'B12345674' }),
      ),
    );
  });

  it('says which documents will be asked for, after a rejection too', async () => {
    serveStatus(
      view({
        application: application({
          status: 'REJECTED',
          rejectionReason: 'DOCUMENTS_NOT_ACCEPTED',
        }),
      }),
    );
    const { i18n } = renderWithProviders(<CompanySettings />);
    const t = i18n!.t;
    await chooseCountry(t('settings.company.country'), 'IT');
    expect(screen.getByTestId('company-details')).toHaveTextContent(
      t('settings.company.documents.eu.COMPANY'),
    );
  });

  it('says why the server refuses a number or a day', async () => {
    serveStatus(view({ application: application() }));
    const { i18n } = renderWithProviders(<CompanySettings />);
    const t = i18n!.t;
    fireEvent.click(
      await screen.findByRole('button', { name: t('settings.company.edit') }),
    );
    for (const [errorCode, details, text] of [
      ['COMPANY_TAX_ID_INVALID', { field: 'taxId' }, "isn't valid"],
      ['COMPANY_PERSONAL_ID_NOT_ACCEPTED', {}, 'identity document'],
      ['COMPANY_REGISTRY_DATE_INVALID', { maxAgeMonths: 12 }, '12 months'],
    ] as const) {
      api.saveDetails.mockRejectedValueOnce({
        status: 400,
        data: { errorCode, details },
      });
      fireEvent.click(
        screen.getByRole('button', { name: t('settings.company.save') }),
      );
      await waitFor(() =>
        expect(toast.error).toHaveBeenLastCalledWith(
          expect.stringContaining(text),
        ),
      );
    }
  });

  it('keeps the number of each country apart', async () => {
    serveStatus(view({ application: application() }));
    const { i18n } = renderWithProviders(<CompanySettings />);
    const t = i18n!.t;
    fireEvent.click(
      await screen.findByRole('button', { name: t('settings.company.edit') }),
    );
    expect(
      screen.getByLabelText(t('settings.company.tax_id_company')),
    ).toHaveValue('B12345674');
    await chooseCountry(t('settings.company.country'), 'PT');
    expect(screen.getByLabelText(t('settings.company.vat_number'))).toHaveValue(
      '',
    );
    await chooseCountry(t('settings.company.country'), 'ES');
    expect(
      screen.getByLabelText(t('settings.company.tax_id_company')),
    ).toHaveValue('B12345674');
  });

  it('shows the DNS record and the meta tag to copy, and checks the domain', async () => {
    serveStatus(view({ application: application() }));
    answers(
      api.checkDomain,
      view({ application: application({ domainProvedAt: '2026-11-14' }) }),
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const { i18n } = renderWithProviders(<CompanySettings />);

    expect(
      await screen.findByText('circlesfera-verification=tok'),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getAllByRole('button', {
        name: i18n!.t('settings.company.copy'),
      })[0],
    );
    expect(writeText).toHaveBeenCalledWith('circlesfera-verification=tok');
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        i18n!.t('settings.company.copied'),
      ),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('settings.company.check_domain'),
      }),
    );
    expect(
      await screen.findByText(i18n!.t('settings.company.domain_proved')),
    ).toBeInTheDocument();
    // The address step opens once the domain is checked.
    expect(screen.getByTestId('company-email')).toBeInTheDocument();
  });

  it('sends a code to an address on the domain and confirms it', async () => {
    const proved = application({ domainProvedAt: '2026-11-14' });
    serveStatus(view({ application: proved }));
    answers(
      api.sendEmailCode,
      view({ application: { ...proved, emailAddress: 'info@acme.es' } }),
    );
    answers(
      api.confirmEmailCode,
      view({
        application: {
          ...proved,
          emailAddress: 'info@acme.es',
          emailVerifiedAt: '2026-11-14',
        },
      }),
    );
    const { i18n } = renderWithProviders(<CompanySettings />);

    fireEvent.change(
      await screen.findByLabelText(i18n!.t('settings.company.address')),
      { target: { value: ' info ' } },
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('settings.company.send_code'),
      }),
    );
    await waitFor(() => expect(api.sendEmailCode).toHaveBeenCalledWith('info'));
    fireEvent.change(
      await screen.findByLabelText(
        i18n!.t('settings.company.code', { address: 'info@acme.es' }),
      ),
      { target: { value: '123456' } },
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('settings.company.confirm_code'),
      }),
    );
    await waitFor(() =>
      expect(api.confirmEmailCode).toHaveBeenCalledWith('123456'),
    );
    expect(
      await screen.findByText(
        i18n!.t('settings.company.email_confirmed', {
          address: 'info@acme.es',
        }),
      ),
    ).toBeInTheDocument();
  });

  it('adds and removes documents, and sends only a complete application', async () => {
    const sole = application({ kind: 'SOLE_TRADER', domain: null });
    serveStatus(view({ application: sole }));
    const withDoc = {
      ...sole,
      documents: [
        {
          id: 'd1',
          fileName: '036.pdf',
          contentType: 'application/pdf',
          sizeBytes: 10,
          createdAt: '2026-11-14',
        },
      ],
    };
    answers(api.addDocument, view({ application: withDoc }));
    answers(api.removeDocument, view({ application: sole }));
    answers(
      api.submit,
      view({
        application: {
          ...withDoc,
          status: 'PENDING',
          submittedAt: '2026-11-14',
        },
      }),
    );
    const { i18n } = renderWithProviders(<CompanySettings />);

    const send = await screen.findByRole('button', {
      name: i18n!.t('settings.company.submit'),
    });
    expect(send).toBeDisabled();
    const file = new File(['%PDF'], '036.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByTestId('company-document-input'), {
      target: { files: [file] },
    });
    await waitFor(() => expect(api.addDocument).toHaveBeenCalledWith(file));
    expect(await screen.findByText('036.pdf')).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('settings.company.submit'),
      }),
    );
    expect(await screen.findByTestId('company-pending')).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith(
      i18n!.t('settings.company.sent'),
    );
  });

  it.each([
    [[true], false],
    [[true, false], true],
  ])(
    'says which documents are not kept, of ones that are %j',
    async (kept, said) => {
      serveStatus(
        view({
          application: application({
            documents: kept.map((keptIfApproved, i) => ({
              id: `d${i}`,
              fileName: `${i}.pdf`,
              contentType: 'application/pdf',
              sizeBytes: 10,
              createdAt: '2026-11-14',
              keptIfApproved,
            })),
          }),
        }),
      );
      const { i18n } = renderWithProviders(<CompanySettings />);
      const card = await screen.findByTestId('company-documents');
      expect(card).toHaveTextContent(
        i18n!.t('settings.company.documents_kept'),
      );
      const notAll = i18n!.t('settings.company.documents_kept_not_all');
      if (said) expect(card).toHaveTextContent(notAll);
      else expect(card).not.toHaveTextContent(notAll);
    },
  );

  it('removes a document from the draft', async () => {
    serveStatus(
      view({
        application: application({
          documents: [
            {
              id: 'd1',
              fileName: 'cif.pdf',
              contentType: 'application/pdf',
              sizeBytes: 10,
              createdAt: '2026-11-14',
            },
          ],
        }),
      }),
    );
    answers(api.removeDocument, view({ application: application() }));
    const { i18n } = renderWithProviders(<CompanySettings />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: i18n!.t('settings.company.remove_document', { name: 'cif.pdf' }),
      }),
    );
    await waitFor(() => expect(api.removeDocument).toHaveBeenCalledWith('d1'));
  });

  it('withdraws an application under review', async () => {
    serveStatus(
      view({
        application: application({
          status: 'PENDING',
          submittedAt: '2026-11-14',
        }),
      }),
    );
    answers(api.withdraw, view());
    const { i18n } = renderWithProviders(<CompanySettings />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: i18n!.t('settings.company.withdraw'),
      }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith(
        i18n!.t('settings.company.withdrawn'),
      ),
    );
  });

  it('shows an approval, and a rejection with its reason and note above a new start', async () => {
    api.status.mockResolvedValueOnce(
      view({ application: application({ status: 'APPROVED' }) }),
    );
    const { i18n, unmount } = renderWithProviders(<CompanySettings />);
    expect(await screen.findByTestId('company-approved')).toHaveTextContent(
      'Acme SL',
    );
    unmount();

    api.status.mockResolvedValueOnce(
      view({
        application: application({
          status: 'REJECTED',
          rejectionReason: 'NAME_NOT_IDENTITY',
          rejectionNote: 'Use the 036.',
        }),
      }),
    );
    renderWithProviders(<CompanySettings />);
    const rejected = await screen.findByTestId('company-rejected');
    expect(rejected).toHaveTextContent(
      i18n!.t('settings.company.reasons.NAME_NOT_IDENTITY'),
    );
    expect(rejected).toHaveTextContent('Use the 036.');
    expect(screen.getByTestId('company-details')).toBeInTheDocument();
  });

  it('says when the clipboard refuses a copy', async () => {
    serveStatus(view({ application: application() }));
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.assign(navigator, { clipboard: { writeText } });
    const { i18n } = renderWithProviders(<CompanySettings />);
    fireEvent.click(
      (
        await screen.findAllByRole('button', {
          name: i18n!.t('settings.company.copy'),
        })
      )[0],
    );
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        i18n!.t('settings.company.copy_failed'),
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('an approved company changes its details into a new application, keeping the mark until it is sent', async () => {
    serveStatus(view({ application: application({ status: 'APPROVED' }) }));
    answers(
      api.saveDetails,
      view({ application: application({ legalName: 'Acme Spain SL' }) }),
    );
    const { i18n } = renderWithProviders(<CompanySettings />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: i18n!.t('settings.company.change_company'),
      }),
    );
    const name = screen.getByLabelText(i18n!.t('settings.company.legal_name'));
    expect(name).toHaveValue('Acme SL');
    fireEvent.change(name, { target: { value: 'Acme Spain SL' } });
    fireEvent.click(
      screen.getByRole('button', { name: i18n!.t('settings.company.save') }),
    );
    expect(await screen.findByTestId('company-draft')).toHaveTextContent(
      'Acme Spain SL',
    );
    expect(api.saveDetails).toHaveBeenCalledWith(
      expect.objectContaining({ legalName: 'Acme Spain SL' }),
    );
  });

  it('changes the details of a draft and goes back to its steps, and withdraws it', async () => {
    serveStatus(view({ application: application() }));
    answers(
      api.saveDetails,
      view({ application: application({ legalName: 'Acme Spain SL' }) }),
    );
    answers(api.withdraw, view());
    const { i18n } = renderWithProviders(<CompanySettings />);

    fireEvent.click(
      await screen.findByRole('button', {
        name: i18n!.t('settings.company.edit'),
      }),
    );
    const name = screen.getByLabelText(i18n!.t('settings.company.legal_name'));
    expect(name).toHaveValue('Acme SL');
    fireEvent.change(name, { target: { value: 'Acme Spain SL' } });
    fireEvent.click(
      screen.getByRole('button', { name: i18n!.t('settings.company.save') }),
    );
    expect(await screen.findByText('Acme Spain SL')).toBeInTheDocument();
    expect(
      screen.getByText(i18n!.t('settings.company.vies_found')),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', {
        name: i18n!.t('settings.company.withdraw'),
      }),
    );
    await waitFor(() => expect(api.withdraw).toHaveBeenCalled());
  });

  it('a draft without a number reads plainly, and opens with the number empty', async () => {
    // A sole trader outside Spain may give no number.
    serveStatus(
      view({
        application: application({
          kind: 'SOLE_TRADER',
          country: 'IT',
          taxId: null,
          domain: null,
          viesValid: null,
        }),
      }),
    );
    const { i18n } = renderWithProviders(<CompanySettings />);
    expect(
      await screen.findByText(
        `${i18n!.t('settings.company.kinds.SOLE_TRADER')} · Italy`,
      ),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: i18n!.t('settings.company.edit') }),
    );
    expect(
      screen.getByLabelText(i18n!.t('settings.company.vat_number_optional')),
    ).toHaveValue('');
  });

  it('a number outside the EU shows in the summary', async () => {
    serveStatus(
      view({
        application: application({
          country: 'US',
          taxId: null,
          registrationNumber: '123456789',
          registryDocumentIssuedOn: '2026-03-01T00:00:00.000Z',
        }),
      }),
    );
    const { i18n } = renderWithProviders(<CompanySettings />);
    expect(
      await screen.findByText(
        `${i18n!.t('settings.company.kinds.COMPANY')} · United States · 123456789 · acme.es`,
      ),
    ).toBeInTheDocument();
  });

  it('says what went wrong when a step is refused', async () => {
    serveStatus(view({ application: application() }));
    api.checkDomain.mockRejectedValue(new Error('x'));
    const { i18n } = renderWithProviders(<CompanySettings />);
    fireEvent.click(
      await screen.findByRole('button', {
        name: i18n!.t('settings.company.check_domain'),
      }),
    );
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
  });
});
