/** Who provides the service, as the law asks a site that sells to say. */
export interface Seller {
  name: string;
  taxId: string;
  address: string;
}

/**
 * From the settings of the build, never from the code, which anybody can
 * read and keep. Null unless all three are set: then there is no page to
 * show. Only that page imports it, so no other carries these data.
 */
export function seller(): Seller | null {
  const name = import.meta.env.VITE_SELLER_NAME?.trim();
  const taxId = import.meta.env.VITE_SELLER_TAX_ID?.trim();
  const address = import.meta.env.VITE_SELLER_ADDRESS?.trim();
  return name && taxId && address ? { name, taxId, address } : null;
}
