/**
 * The features with a page of their own on the marketing site, at
 * /features/:slug. Any other slug sends the reader back to /features, so
 * search engines may list exactly these (PD-095); the backend's preview
 * page and the web app's nginx read the same list.
 */
export const FEATURE_SLUGS = [
  'feed',
  'frames',
  'direct',
  'live',
  'creator',
] as const;

export type FeatureSlug = (typeof FEATURE_SLUGS)[number];

export function isFeatureSlug(value: string): value is FeatureSlug {
  return (FEATURE_SLUGS as readonly string[]).includes(value);
}
