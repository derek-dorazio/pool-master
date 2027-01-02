import { profileErrors, profileIdentityOf } from './profile-identity';
import { zCappedGroupsLayout, zPlatformTierProfileWriteRequest, zTierRange } from '@poolmaster/contract/sdk/schemas';
import { toNestErrors } from '@hookform/resolvers';
import type { FieldError, Resolver } from 'react-hook-form';
import { explicitOrderValues, FieldOrderBasisOrder, PlatformTierProfileLastTier, TierProfileType } from '@poolmaster/contract';
import type { PlatformTierProfileWriteRequest } from '@/lib/api';
import { numberFieldErrors } from '@/lib/number-field-errors';

/** The tier profile editor's form (#1849, #2160): its values, the request they make, and its checks. */

const { shape } = zCappedGroupsLayout;
const countRange = (min: number, max: number) => `From ${min} to ${max}.`;

const LAST_TIER_MAX_BLANK = 'Enter the most the last tier takes.';
const tierErrors = numberFieldErrors({
  tierCount: { schema: shape.tierCount, range: countRange, blank: 'Enter how many tiers.', whole: 'Whole numbers only.' },
  tierSize: { schema: shape.tierSize, range: countRange, blank: 'Enter how many go in each tier.', whole: 'Whole numbers only.' },
  lastTierMax: { schema: shape.lastTierMax, range: countRange, blank: LAST_TIER_MAX_BLANK, whole: 'Whole numbers only.' },
  fromValue: { schema: zTierRange.shape.fromValue, range: countRange, blank: 'Enter where the tier starts.', whole: 'Whole numbers only.' },
  toValue: { schema: zTierRange.shape.toValue.unwrap(), range: countRange, blank: 'Enter where the tier ends.', whole: 'Whole numbers only.' },
});

type CappedGroupsRequest = Extract<PlatformTierProfileWriteRequest, { lastTier: typeof PlatformTierProfileLastTier.CAPPED }>;
type RangesRequest = Extract<PlatformTierProfileWriteRequest, { type: typeof TierProfileType.RANGES }>;
/** A range row as the form holds it: its tier is its place in the list. */
type RangeRow = Omit<RangesRequest['ranges'][number], 'tierNumber'>;

/**
 * The form's values: both layouts' fields at once, so switching the type keeps what was typed
 * in the other. The save sends only the chosen layout's (`requestOf`).
 */
export type TierProfileFormValues = Omit<CappedGroupsRequest, 'type' | 'lastTier' | 'lastTierMax'> & {
  type: PlatformTierProfileWriteRequest['type'];
  lastTier: PlatformTierProfileLastTier;
  lastTierMax: number | null;
  ranges: RangeRow[];
};

const ALL_SOURCES = explicitOrderValues(FieldOrderBasisOrder);
export const NEW_RANGE: RangeRow = { fromValue: 1, toValue: null };

/** A new tier profile's form as it opens; a profile once made is never edited (#2364). */
export const NEW_TIER_PROFILE: TierProfileFormValues = {
  code: '',
  name: '',
  description: '',
  sources: ALL_SOURCES,
  type: TierProfileType.EQUAL_GROUPS,
  tierCount: 6,
  tierSize: 10,
  lastTier: PlatformTierProfileLastTier.ALL_REMAINING,
  lastTierMax: null,
  ranges: [NEW_RANGE],
};

/** The request for the chosen layout: a cap only for a capped last tier, each range numbered by its place. */
export function requestOf(values: TierProfileFormValues) {
  const identity = profileIdentityOf({ code: values.code, name: values.name, description: values.description, sources: values.sources });
  if (values.type === TierProfileType.RANGES) {
    return { ...identity, type: values.type, ranges: values.ranges.map((range, index) => ({ tierNumber: index + 1, fromValue: range.fromValue, toValue: range.toValue })) };
  }
  const groups = { ...identity, type: values.type, tierCount: values.tierCount, tierSize: values.tierSize };
  return values.lastTier === PlatformTierProfileLastTier.CAPPED
    ? { ...groups, lastTier: values.lastTier, lastTierMax: values.lastTierMax }
    : { ...groups, lastTier: values.lastTier };
}

/**
 * The request's own shape, checked on the request the save would send: the paths are the form's
 * (`tierCount`, `ranges.1.toValue`), since the two share field names, so each issue is set once on
 * the form's error tree at its own path. Whether the layout can be used (ranges with no gap) is the
 * server's call.
 */
export const tierProfileResolver: Resolver<TierProfileFormValues> = async (values, _context, options) => {
  const parsed = await zPlatformTierProfileWriteRequest.safeParseAsync(requestOf(values), { error: profileErrors(tierErrors) });
  if (parsed.success) return { values, errors: {} };
  const flat: Record<string, FieldError> = {};
  // A value missing from every shape of the request fails as a whole, naming no field, so the one
  // value only the capped shape has is looked at here.
  if (values.type === TierProfileType.EQUAL_GROUPS && values.lastTier === PlatformTierProfileLastTier.CAPPED && values.lastTierMax === null) {
    flat['lastTierMax'] = { type: 'invalid_type', message: LAST_TIER_MAX_BLANK };
  }
  for (const issue of parsed.error.issues) {
    const path = issue.path.join('.');
    flat[path] ??= { type: issue.code, message: issue.message };
  }
  return { values: {}, errors: toNestErrors(flat, options) };
};

