import { loadEnv, type Plugin } from 'vite';

/**
 * Says whether there is a legal notice: the links to it are on every public
 * page, and need not carry who it names. The data are read from where the app
 * reads them, the files of the mode included.
 */
export function legalNotice(): Plugin {
  return {
    name: 'legal-notice',
    config({ envDir }, { mode }) {
      const seller = loadEnv(
        mode,
        envDir || import.meta.dirname,
        'VITE_SELLER_',
      );
      process.env.VITE_HAS_LEGAL_NOTICE = String(
        ['NAME', 'TAX_ID', 'ADDRESS'].every((part) =>
          seller[`VITE_SELLER_${part}`]?.trim(),
        ),
      );
    },
  };
}
