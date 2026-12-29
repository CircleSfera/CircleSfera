import { describe, expect, it } from 'vitest';
import en from '../locales/en.json';
import es from '../locales/es.json';
import { createTestI18n } from '../test/test-utils';
import { planFeatureLabel } from './planFeatures';

// The features a platform plan can include, as the server lists them
// (PLAN_FEATURE_KEYS in circlesfera-backend/src/common/constants/
// plan-features.constants.ts). A plan names only what is built.
const PLAN_FEATURE_KEYS = [
  'verified_badge',
  'priority_support',
  'no_promoted_content',
  'profile_colour',
  'stories_plus',
  'advanced_analytics',
  'team_access',
  'studio_pro',
];

describe('planFeatureLabel', () => {
  it('names a known feature in the reader language', () => {
    expect(planFeatureLabel('priority_support', createTestI18n('en').t)).toBe(
      'Priority support',
    );
    expect(planFeatureLabel('priority_support', createTestI18n('es').t)).toBe(
      'Soporte prioritario',
    );
  });

  it('writes a feature it has no text for as plain words', () => {
    expect(planFeatureLabel('early_access', createTestI18n('en').t)).toBe(
      'early access',
    );
  });

  it('both languages name exactly the features a plan can include today', () => {
    const sorted = [...PLAN_FEATURE_KEYS].sort();
    expect(Object.keys(es.pricingPage.features).sort()).toEqual(sorted);
    expect(Object.keys(en.pricingPage.features).sort()).toEqual(sorted);
  });
});
