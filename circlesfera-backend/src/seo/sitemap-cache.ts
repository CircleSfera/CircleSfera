// The site map's cache (SeoService) keeps every entry under a generation, a
// value of its own in the cache. Dropping that value retires every entry at
// once: the next request starts a new generation and reads the database
// again. A write that changes whether a Profile may be listed (made private,
// banned, suspended, deleted) drops it through forgetCachedProfiles, so the
// site map never lists a Profile for the rest of its hour after it leaves.
// No dependency here, so that any module can use it.
export const SITEMAP_CACHE_PREFIX = 'seo:sitemap:';
export const SITEMAP_GENERATION_KEY = `${SITEMAP_CACHE_PREFIX}generation`;
