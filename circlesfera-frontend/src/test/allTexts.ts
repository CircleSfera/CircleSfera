import enApp from '../locales/en.json';
import esApp from '../locales/es.json';
import enStaff from '../locales/staff.en.json';
import esStaff from '../locales/staff.es.json';

// Every text there is, the app's and the staff sites', for the tests.
export const en = { ...enApp, ...enStaff };
export const es = { ...esApp, ...esStaff };
