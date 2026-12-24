// Amounts travel as integer cents; the platform charges in EUR.
export function formatCents(
  cents: number,
  language: string,
  currency = 'EUR',
): string {
  return (cents / 100).toLocaleString(language, {
    style: 'currency',
    currency: currency.toUpperCase(),
  });
}

// An amount as a person types it, with a comma or a point, in cents. Null when
// it is not one.
export function parseCents(typed: string): number | null {
  const parts = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(typed.trim());
  if (!parts) return null;
  return Number(parts[1]) * 100 + Number((parts[2] ?? '').padEnd(2, '0'));
}

// A whole amount of euros with no decimals, for fixed choices such as a
// promotion's budget.
export function formatWholeEuros(euros: number, language: string): string {
  return euros.toLocaleString(language, {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: 0,
  });
}
