/**
 * How a person's ads are chosen (Notion → Product → Product
 * Specifications → Advertising: Pixel, Conversions and Audiences, section 3).
 *
 * - PERSONALISED: with their activity on advertisers' websites and apps
 *   (Pixel and Conversions API), and advertisers' audiences may include them.
 * - GENERAL: only by context (the topic of what they are watching, their
 *   country and language) and the interests they choose.
 *
 * Accepting the Terms is not this consent: it is asked apart, never
 * pre-selected, and withdrawn as easily as it is given.
 */
export const AD_CHOICES = ['PERSONALISED', 'GENERAL'] as const;
export type AdChoice = (typeof AD_CHOICES)[number];

/** Where the person answered: the screen after sign-up or on next open, or Settings → Ads. */
export const AD_CONSENT_SOURCES = ['PROMPT', 'SETTINGS'] as const;
export type AdConsentSource = (typeof AD_CONSENT_SOURCES)[number];

/**
 * The version of the texts the screen shows, stored with every answer as
 * proof of what the person saw. It is the date the owner decided them; it
 * changes whenever the texts change, and then the person is asked again
 * (after a "no", not before AD_CONSENT_NO_REASK_MONTHS).
 *
 * In this version ads are in the person's language and chosen by their
 * country, not their city. The "Never" list says no ad at all is shown to
 * anyone under 18 or without a date of birth.
 */
export const AD_CONSENT_TEXT_VERSION = '2026-12-24';

/** After a "no", the screen is not shown again for at least this long. */
export const AD_CONSENT_NO_REASK_MONTHS = 6;

/**
 * Personalised advertising is never used for anyone younger: the screen is
 * not shown and the answer is always GENERAL.
 */
export const AD_PERSONALISATION_MIN_AGE = 18;

/**
 * No ad of any kind, contextual ones and promoted posts included, is shown
 * to anyone younger, nor to an account without a date of birth. Their views are never counted nor charged, and the
 * audience a promotion is sold on leaves them out.
 */
export const ADS_MIN_AGE = 18;

/**
 * The feature flag (Admin → Experiments) that shows the screen, and the same
 * choice in Settings → Ads. Off until the legal review is done; while it is
 * off nobody is asked. The objection to ads chosen by context does not wait
 * for it, and the server rules apply either way.
 */
export const ADS_CONSENT_FLAG = 'ads_consent';

/** What GET /users/me/ads-consent answers. */
export interface AdConsentStatus {
  /** The last answer the person gave, or null when they never answered. */
  choice: AdChoice | null;
  /** When that answer was given (ISO 8601), or null. */
  decidedAt: string | null;
  /** The version of the texts shown when they answered, or null. */
  textVersion: string | null;
  /** The version of the texts the screen must show now. */
  currentTextVersion: string;
  /** False under AD_PERSONALISATION_MIN_AGE: only GENERAL may apply. */
  personalisationAllowed: boolean;
  /**
   * The account has no date of birth, so it is treated as under age until
   * one is added (verifying the identity reads it from the document).
   */
  dateOfBirthMissing: boolean;
  /**
   * What applies now: PERSONALISED only for someone 18 or older whose last answer was
   * PERSONALISED to the current texts; GENERAL otherwise.
   */
  effectiveChoice: AdChoice;
  /**
   * Since when the person objects to ads chosen by context (ISO 8601): the
   * topic of what they watch, their country and their interests. Null when
   * they do not. While they object, effectiveChoice is GENERAL.
   */
  contextObjectedAt: string | null;
  /**
   * Whether the app must show the screen now. Never while the flag is off,
   * and never to an app that carries other texts than currentTextVersion.
   */
  askNow: boolean;
}

/** The query parameter of GET /users/me/ads-consent with the app's texts. */
export const AD_CONSENT_TEXT_VERSION_PARAM = 'textVersion';
