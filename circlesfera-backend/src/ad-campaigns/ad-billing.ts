import {
  type AdBillingAddress,
  ErrorCode,
  isEuCountry,
  viesPrefix,
} from '@circlesfera/shared';
import type { Prisma } from '@prisma/client';
import { AppException } from '../common/errors/app.exception.js';
import type { CryptoService } from '../common/services/crypto.service.js';
import { askVies } from '../company-verification/company-checks.js';
import { openNumbers } from '../company-verification/company-numbers.js';

// Where CircleSfera sells from: a company here pays VAT like anybody, with a
// VAT number or without.
const SELLER_COUNTRY = 'ES';

// The most the payment provider prints of a field of an invoice.
const INVOICE_FIELD_MAX_LENGTH = 140;

// A Spanish postal code: its first two digits are the province's, 01 to 52.
const SPANISH_POSTAL_CODE = /^(?:0[1-9]|[1-4]\d|5[0-2])\d{3}$/;

// The provinces out of the territory of the Spanish VAT: Las Palmas, Santa
// Cruz de Tenerife, Ceuta and Melilla.
const OUTSIDE_SPANISH_VAT = /^(?:35|38|51|52)/;

// What the invoice of a company there says of why it carries no VAT.
const OUTSIDE_SPANISH_VAT_MENTION =
  'Operación no sujeta al IVA (artículo 69 de la Ley 37/1992). Inversión del sujeto pasivo: el cliente declara el impuesto de su territorio (IGIC o IPSI).';

export type BilledCompany = {
  legalName: string;
  // ISO 3166-1 alpha-2, as its verification proved it.
  country: string;
  // The VAT number with its prefix, only when it makes the sale one without
  // VAT: a company of another member state whose number VIES confirms.
  euVatId: string | null;
  // Any other number of the company, to print on the invoice.
  invoiceField: { name: string; value: string } | null;
};

// The verified company of a Profile, as its invoices name it.
//
// The payment provider takes the VAT off for any VAT number with the right
// shape, whatever VIES says of it. So a number is given to it as such only
// when VIES confirms it: asked now, or, when it cannot be asked, as it
// answered when the company was verified. Any other is printed on the
// invoice, and VAT is charged.
export async function billedCompany(
  prisma: Pick<Prisma.TransactionClient, 'companyVerification'>,
  crypto: Pick<CryptoService, 'decrypt'>,
  profileId: string,
  vies: typeof askVies = askVies,
): Promise<BilledCompany> {
  const row = await prisma.companyVerification.findFirst({
    where: { profileId, status: 'APPROVED' },
    orderBy: { decidedAt: 'desc' },
    select: {
      legalName: true,
      country: true,
      taxId: true,
      registrationNumber: true,
      viesValid: true,
    },
  });
  if (!row) {
    throw AppException.Forbidden(
      ErrorCode.ADS_COMPANY_NOT_VERIFIED,
      'Verify the company of this Profile first',
    );
  }
  const { legalName, viesValid, ...company } = openNumbers(crypto, row);
  // Applications made before the country was asked are Spanish.
  const country = company.country ?? SELLER_COUNTRY;
  const number = company.taxId ?? company.registrationNumber;

  if (company.taxId && country !== SELLER_COUNTRY && isEuCountry(country)) {
    const answer = await vies(country, company.taxId);
    if (answer?.valid ?? viesValid === true) {
      return {
        legalName,
        country,
        euVatId: `${viesPrefix(country)}${company.taxId}`,
        invoiceField: null,
      };
    }
  }
  return {
    legalName,
    country,
    euVatId: null,
    invoiceField: number
      ? {
          name: country === SELLER_COUNTRY ? 'NIF' : 'Tax ID',
          value: number.slice(0, INVOICE_FIELD_MAX_LENGTH),
        }
      : null,
  };
}

const badAddress = () =>
  AppException.BadRequest(
    ErrorCode.AD_BILLING_ADDRESS_INVALID,
    'The VAT cannot be worked out for this address',
  );

// The address of the company, in the country its verification proved. Each
// part is said, empty when it has none, so an earlier one does not stay.
export function billingAddress(country: string, address: AdBillingAddress) {
  if (
    country === SELLER_COUNTRY &&
    !SPANISH_POSTAL_CODE.test(address.postalCode ?? '')
  ) {
    throw badAddress();
  }
  return {
    country,
    line1: address.line1,
    line2: address.line2 ?? '',
    city: address.city,
    postal_code: address.postalCode ?? '',
    state: address.state ?? '',
  };
}

// What an invoice to that address must say of its tax, or null when the
// amounts say it all.
export function invoiceTaxMention(
  address: ReturnType<typeof billingAddress>,
): string | null {
  return address.country === SELLER_COUNTRY &&
    OUTSIDE_SPANISH_VAT.test(address.postal_code)
    ? OUTSIDE_SPANISH_VAT_MENTION
    : null;
}

// The payment provider's refusal of an address it cannot work the VAT out
// for, as the person's mistake it is; anything else as it came.
export function addressRefusal(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code ===
    'customer_tax_location_invalid'
    ? badAddress()
    : error;
}
