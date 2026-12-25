import { describe, expect, it } from 'vitest';
import { topicsInForce } from './post-topics-in-force.js';

describe('topicsInForce', () => {
  it('starts at midnight UTC of the day the Privacy Policy says so', () => {
    expect(topicsInForce(Date.parse('2027-01-19T23:59:59.999Z'))).toBe(false);
    expect(topicsInForce(Date.parse('2027-01-20T00:00:00.000Z'))).toBe(true);
  });
});
