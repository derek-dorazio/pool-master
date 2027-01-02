import { describe, expect, it } from 'vitest';
import { PlatformTierProfileLastTier, TierProfileType } from '@poolmaster/contract';
import { NEW_TIER_PROFILE, requestOf, tierProfileResolver, type TierProfileFormValues } from './tier-profile-form';

const named: TierProfileFormValues = { ...NEW_TIER_PROFILE, code: 'TOP_TENS', name: 'Top tens', description: 'Ten a tier' };
const identity = { code: 'TOP_TENS', name: 'Top tens', description: 'Ten a tier', sources: NEW_TIER_PROFILE.sources };

describe('the tier profile request', () => {
  it('numbers each range by its place and sends no equal-group fields for a ranges profile', () => {
    const request = requestOf({ ...named, type: TierProfileType.RANGES, ranges: [{ fromValue: 1, toValue: 5 }, { fromValue: 6, toValue: null }] });

    expect(request).toEqual({ ...identity, type: TierProfileType.RANGES, ranges: [{ tierNumber: 1, fromValue: 1, toValue: 5 }, { tierNumber: 2, fromValue: 6, toValue: null }] });
  });

  it('keeps the last tier\'s most only when the last tier is capped', () => {
    const capped = requestOf({ ...named, lastTier: PlatformTierProfileLastTier.CAPPED, lastTierMax: 12 });
    const allRemaining = requestOf({ ...named, lastTier: PlatformTierProfileLastTier.ALL_REMAINING, lastTierMax: 12 });

    expect(capped).toMatchObject({ type: TierProfileType.EQUAL_GROUPS, lastTier: PlatformTierProfileLastTier.CAPPED, lastTierMax: 12 });
    expect(allRemaining).toMatchObject({ lastTier: PlatformTierProfileLastTier.ALL_REMAINING });
    expect(allRemaining).not.toHaveProperty('lastTierMax');
  });
});

describe('the tier profile form check', () => {
  const resolve = (values: TierProfileFormValues) => tierProfileResolver(values, undefined, { fields: {}, shouldUseNativeValidation: false });

  it('passes a complete profile through with no errors', async () => {
    await expect(resolve(named)).resolves.toEqual({ values: named, errors: {} });
  });

  it('refuses a profile with no code and keeps the error on the form\'s field', async () => {
    const result = await resolve({ ...named, code: '' });

    expect(result.values).toEqual({});
    expect(result.errors).toHaveProperty('code');
  });

  it('asks for the most in a capped last tier under that field, and not for one that takes everyone left', async () => {
    const capped = await resolve({ ...named, lastTier: PlatformTierProfileLastTier.CAPPED, lastTierMax: null });
    const allRemaining = await resolve({ ...named, lastTier: PlatformTierProfileLastTier.ALL_REMAINING, lastTierMax: null });

    expect(capped.errors.lastTierMax?.message).toBe('Enter the most the last tier takes.');
    expect(allRemaining.errors).toEqual({});
  });

  it('keeps a range row\'s error on that row\'s field when the form names its mounted fields', async () => {
    const ranges: TierProfileFormValues = { ...named, type: TierProfileType.RANGES, ranges: [{ fromValue: 1, toValue: 0 }] };

    const result = await tierProfileResolver(ranges, undefined, { fields: {}, names: ['ranges.0.fromValue', 'ranges.0.toValue'], shouldUseNativeValidation: false });

    expect(result.errors.ranges?.[0]?.toValue?.message).toEqual(expect.any(String));
  });
});
