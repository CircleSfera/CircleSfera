// The site map's cache (SeoService) keeps every entry under a generation, a
// value of its own in the cache. Dropping that value retires every entry at
// once: the next request starts a new generation and reads the database
// again. A write that changes whether a Profile, or its posts, may be listed
// (made private, banned, suspended, deleted, its posts turned off) drops it
// through forgetCachedProfiles, so the site map never lists a Profile or
// those posts for the rest of its hour after they leave. A single post that
// leaves (deleted, archived, hidden by moderation, its caption or cover
// edited and waiting for automatic moderation again) does not drop it: those
// writes hold no cache. Its address stays in its part until the hour ends,
// and its page answers noindex at once.
// No dependency here, so that any module can use it.
export const SITEMAP_CACHE_PREFIX = 'seo:sitemap:';
export const SITEMAP_GENERATION_KEY = `${SITEMAP_CACHE_PREFIX}generation`;
