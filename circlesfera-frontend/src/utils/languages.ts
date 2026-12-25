import { AD_LANGUAGES, type AdLanguage } from '@circlesfera/shared';

// The name of a language of the app in the reader's language, as it is
// written inside a sentence.
export function languageName(code: AdLanguage, reader: string): string {
  return new Intl.DisplayNames([reader], { type: 'language' }).of(code) ?? code;
}

// The languages something paid for is aimed at, or none when it is for every
// person whatever language they use the app in.
export function aimedLanguages(languages: AdLanguage[] = []): AdLanguage[] {
  return languages.length < AD_LANGUAGES.length ? languages : [];
}
