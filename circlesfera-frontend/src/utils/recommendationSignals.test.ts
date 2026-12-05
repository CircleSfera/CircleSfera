import { describe, expect, it } from 'vitest';
import { createTestI18n } from '../test/test-utils';
import {
  recommendationSignalText,
  recommendationSignalTexts,
} from './recommendationSignals';

// Every signal FeedService.buildRecommendationMeta can send.
const FEED_SIGNALS = [
  'close_friend',
  'following',
  'favorite',
  'interest_match',
  'high_engagement',
  'ranked_for_you',
  'popular',
  'new',
];

describe('recommendationSignalText', () => {
  for (const lng of ['en', 'es'] as const) {
    it(`gives every signal of the feed a text of its own in ${lng}, never its technical name`, () => {
      const { t } = createTestI18n(lng);
      const generic = t('post.recommendation.signals_desc.generic');
      for (const signal of FEED_SIGNALS) {
        const text = recommendationSignalText(signal, t);
        expect(text).not.toBe(generic);
        expect(text).not.toMatch(/post\.recommendation|_/);
        if (signal.includes('_')) {
          expect(text).not.toContain(signal.replace(/_/g, ' '));
        }
      }
    });
  }

  it('names the three signals that used to show as technical names', () => {
    const { t } = createTestI18n('es');
    expect(recommendationSignalText('interest_match', t)).toBe(
      'Se parece a lo que te ha interesado hasta ahora.',
    );
    expect(recommendationSignalText('high_engagement', t)).toBe(
      'Esta publicación está recibiendo mucha interacción en la plataforma en este momento.',
    );
    expect(recommendationSignalText('following', t)).toBe(
      'Sigues a quien la ha publicado.',
    );
  });

  it('gives a signal it does not know a general reason, without its name', () => {
    const { t } = createTestI18n('en');
    const text = recommendationSignalText('trending_nearby', t);
    expect(text).toBe('For You recommends it to you.');
    expect(text).not.toMatch(/trending/);
  });

  it('says each reason once when two signals share it', () => {
    const { t } = createTestI18n('en');
    expect(
      recommendationSignalTexts(['popular', 'high_engagement'], t),
    ).toEqual([t('post.recommendation.signals_desc.popular')]);
  });
});
