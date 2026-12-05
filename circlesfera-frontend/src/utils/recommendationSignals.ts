import type { TFunction } from 'i18next';

// Why a post is shown, in the reader's language, for each signal the feed
// sends (FeedService.buildRecommendationMeta). A signal the app has no text
// for yet gets a general reason, never its technical name.
export function recommendationSignalText(signal: string, t: TFunction): string {
  switch (signal) {
    case 'ranked_for_you':
      return t('post.recommendation.signals_desc.ranked_for_you');
    case 'interest_match':
      return t('post.recommendation.signals_desc.interest_match');
    case 'popular':
    case 'high_engagement':
      return t('post.recommendation.signals_desc.popular');
    case 'network':
    case 'popular_in_network':
      return t('post.recommendation.signals_desc.network');
    case 'close_friend':
      return t('post.recommendation.signals_desc.close_friend');
    case 'following':
      return t('post.recommendation.signals_desc.following');
    case 'favorite':
      return t('post.recommendation.signals_desc.favorite');
    case 'new':
      return t('post.recommendation.signals_desc.new');
    default:
      return t('post.recommendation.signals_desc.generic');
  }
}

// The reasons to show, each once: two signals may share a text.
export function recommendationSignalTexts(
  signals: readonly string[],
  t: TFunction,
): string[] {
  return [...new Set(signals.map((s) => recommendationSignalText(s, t)))];
}
