import { createContext } from 'react';

/**
 * The title at the head of the settings page being shown. A section with the
 * same title does not write it a second time.
 */
export const SettingsPageTitle = createContext<string | null>(null);
