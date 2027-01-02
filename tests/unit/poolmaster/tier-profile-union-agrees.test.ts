/**
 * The generated tier profile write schema judges a request as the API's own schema does (#3162 D3).
 *
 * The API's schema is a discriminated union on `type` (published as `oneOf`); the generated form
 * schema is a plain `z.union` of the same objects. Each option carries its own `type` literal, and
 * the two equal-groups ones their own `lastTier`, so at most one option can match: the two must accept and refuse the same requests.
 */
import { expect } from '@jest/globals';
import '../../../packages/shared/dto';
import { registeredSchemas } from '../../../packages/shared/dto/schema-registry';
import { zPlatformTierProfileWriteRequest } from '../../../packages/contract/generated/hey-api/zod.gen';

/** The API's own schema, as published under its component name and validated by its routes. */
const apiSchema = registeredSchemas().find((registered) => registered.name === 'PlatformTierProfileWriteRequest')?.schema;

const identity = { code: 'TIERS_6_OF_10', name: '6 tiers of 10', description: 'Six tiers of ten for golf fields.', sources: ['RANKING'] };
const equalGroups = { ...identity, type: 'EQUAL_GROUPS', tierCount: 6, tierSize: 10, lastTier: 'ALL_REMAINING' };
const ranges = { ...identity, type: 'RANGES', ranges: [{ tierNumber: 1, fromValue: 1, toValue: 4 }, { tierNumber: 2, fromValue: 5, toValue: null }] };

const REQUESTS: ReadonlyArray<readonly [string, unknown]> = [
  ['a whole EQUAL_GROUPS profile', equalGroups],
  ['a whole RANGES profile', ranges],
  ['EQUAL_GROUPS without its tier size', { ...equalGroups, tierSize: undefined }],
  ['RANGES carrying only equal-group fields', { ...equalGroups, type: 'RANGES' }],
  ['EQUAL_GROUPS carrying only ranges', { ...ranges, type: 'EQUAL_GROUPS' }],
  ['a layout type nobody knows', { ...equalGroups, type: 'BY_ODDS' }],
  ['no layout type', { ...identity, tierCount: 6, tierSize: 10, lastTier: 'ALL_REMAINING' }],
  ['no code', { ...equalGroups, code: undefined }],
  ['no sources', { ...ranges, sources: [] }],
  ['a range with no tier number', { ...ranges, ranges: [{ fromValue: 1, toValue: null }] }],
  ['a capped last tier with its most', { ...equalGroups, lastTier: 'CAPPED', lastTierMax: 5 }],
  ['a capped last tier without its most', { ...equalGroups, lastTier: 'CAPPED' }],
  ['a capped last tier whose most is null', { ...equalGroups, lastTier: 'CAPPED', lastTierMax: null }],
  ['a last tier nobody knows', { ...equalGroups, lastTier: 'SOME' }],
  ['not an object', 'EQUAL_GROUPS'],
];

describe('the generated tier profile write schema against the API schema', () => {
  it.each(REQUESTS)('accepts or refuses %s as the API schema does', (_label, request) => {
    expect(zPlatformTierProfileWriteRequest.safeParse(request).success).toBe(apiSchema?.safeParse(request).success);
  });

  it('requires the most in the last tier exactly when that tier is capped', () => {
    const missing = zPlatformTierProfileWriteRequest.safeParse({ ...equalGroups, lastTier: 'CAPPED' });
    const capped = zPlatformTierProfileWriteRequest.safeParse({ ...equalGroups, lastTier: 'CAPPED', lastTierMax: 5 });
    const allRemaining = zPlatformTierProfileWriteRequest.safeParse({ ...equalGroups, lastTierMax: 5 });

    expect([missing.success, capped.success]).toEqual([false, true]);
    // A cap is no part of that shape, so it does not come through.
    expect(allRemaining.data).toEqual(equalGroups);
  });

  it('finds the API schema published under its name', () => {
    expect(apiSchema).toBeDefined();
  });

  it('accepts both whole layouts, so the table compares acceptance as well as refusal', () => {
    expect([equalGroups, ranges].map((request) => zPlatformTierProfileWriteRequest.safeParse(request).success)).toEqual([true, true]);
  });
});
