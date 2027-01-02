import { describe, expect, it } from 'vitest';
import { pickValue } from './pick-value';

describe('what a saved pick shows beside its name', () => {
  it('is the tier\'s number in a tiered contest', () => {
    expect(pickValue({ tierNumber: 2, price: null })).toBe('2');
  });

  it('is the price in dollars where the pick has a price and no tier', () => {
    expect(pickValue({ tierNumber: null, price: 11500 })).toBe('$11,500');
  });

  it('is nothing where the API sends neither a tier nor a price', () => {
    expect(pickValue({ tierNumber: null, price: null })).toBeNull();
  });
});
