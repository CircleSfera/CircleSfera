// Canonical ops toggles for `system_settings` (admin Configuración global).
export const SYSTEM_SETTING_KEYS = {
  MAINTENANCE_MODE: 'maintenance_mode',
  REGISTRATION_OPEN: 'registration_open',
  CONTENT_POSTING_ENABLED: 'content_posting_enabled',
  LIVE_STREAMS_ENABLED: 'live_streams_enabled',
  TURNSTILE_REQUIRED: 'turnstile_required',
  EMAIL_VERIFICATION_REQUIRED: 'email_verification_required',
  PAYMENTS_ENABLED: 'payments_enabled',
  PROMOTIONS_ON_SALE: 'promotions_on_sale',
  ADS_ON_SALE: 'ads_on_sale',
} as const;

export type SystemSettingKey =
  (typeof SYSTEM_SETTING_KEYS)[keyof typeof SYSTEM_SETTING_KEYS];

export interface SystemSettingDefault {
  key: SystemSettingKey;
  value: string;
  description: string;
}

export const SYSTEM_SETTING_DEFAULTS: readonly SystemSettingDefault[] = [
  {
    key: SYSTEM_SETTING_KEYS.MAINTENANCE_MODE,
    value: 'false',
    description:
      'When enabled, the consumer API returns 503 except health, CSRF, webhooks and Admin Panel routes.',
  },
  {
    key: SYSTEM_SETTING_KEYS.REGISTRATION_OPEN,
    value: 'true',
    description: 'Allow new user registration on the platform.',
  },
  {
    key: SYSTEM_SETTING_KEYS.CONTENT_POSTING_ENABLED,
    value: 'true',
    description: 'Allow creating posts and stories.',
  },
  {
    key: SYSTEM_SETTING_KEYS.LIVE_STREAMS_ENABLED,
    value: 'true',
    description: 'Allow starting live streams.',
  },
  {
    key: SYSTEM_SETTING_KEYS.TURNSTILE_REQUIRED,
    value: 'true',
    description:
      'Require a Cloudflare Turnstile token on register and login. Skipped when the secret is unset outside production.',
  },
  {
    key: SYSTEM_SETTING_KEYS.EMAIL_VERIFICATION_REQUIRED,
    value: 'true',
    description:
      'Require a verified email before posts, follows, messages, likes, uploads and profile edits.',
  },
  {
    key: SYSTEM_SETTING_KEYS.PAYMENTS_ENABLED,
    value: 'true',
    description:
      'Allow new payments: plans and promotions. While off nothing new is charged.',
  },
  {
    // On: promotions are sold. Staff turn it off from the global settings
    // to stop new sales at once.
    key: SYSTEM_SETTING_KEYS.PROMOTIONS_ON_SALE,
    value: 'true',
    description:
      'Sell new promotions. While off nobody can buy one; promotions already bought keep running.',
  },
  {
    // Off until the advertising terms are approved. While off nobody writes
    // a campaign; what was written is still read and deleted.
    key: SYSTEM_SETTING_KEYS.ADS_ON_SALE,
    value: 'false',
    description:
      'Open the Ads Manager to Business Profiles with a verified company. Keep it off until the advertising terms are approved: while off nobody can create or change a campaign.',
  },
] as const;

/** Whether a value fits a setting: every setting is a switch. */
export function isValidSettingValue(value: unknown): value is string {
  return value === 'true' || value === 'false';
}

export const SYSTEM_SETTING_CACHE_TTL_MS = 30_000;
