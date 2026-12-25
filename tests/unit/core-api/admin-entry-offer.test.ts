/**
 * What a root admin's entry of a fact may do before any value (#3894), against the entry's own
 * decision: `entryOfferOf` is the part of `decideAdminEntry` no value decides, so for every policy,
 * standing override and stored value, the offer refuses exactly where the entry of a new value does.
 */
import { AdminOverrideFact, AdminOverrideKind } from '@poolmaster/shared/domain';
import { decideAdminEntry, entryOfferOf } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry';
import { ADMIN_OVERRIDE_FACT_POLICIES, AdminOverridePolicy, type AdminOverrideFactPolicy } from '../../../packages/core-api/src/modules/admin-overrides/fact-policies';
import { factAt, standingOverrideOn } from '../../support/standing-overrides';

/** The odds fact under `policy`: a number full once stored, as a field row's ranking, seed and odds are. */
function numberFact(policy: AdminOverridePolicy): AdminOverrideFactPolicy<number> {
  return { ...ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN], policy };
}

const STANDING = [null, standingOverrideOn('row-1', { kind: AdminOverrideKind.FILL, ...factAt(AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN) })] as const;
const CASES = Object.values(AdminOverridePolicy).flatMap((policy) => STANDING.flatMap((standing) => [null, 7].map((stored) => ({ policy, standing, stored }))));

describe('entryOfferOf', () => {
  it.each(CASES)('refuses an entry of $policy (standing $standing.kind, stored $stored) exactly where decideAdminEntry refuses a new value, with the same refusal and kind', ({ policy, standing, stored }) => {
    const fact = numberFact(policy);
    const offer = entryOfferOf(fact, standing, stored);
    // A value the fact holds nowhere: neither stored, nor what Remove would restore.
    const decision = decideAdminEntry(fact, standing, stored, 99, null);

    expect(offer.refused).toBe(decision.refused);
    if (offer.refused === null && decision.refused === null) expect(offer.kind).toBe(decision.kind);
  });

  it('offers an entry over a standing override whatever the feed states, keeping its kind, and refuses a fill the feed states in full', () => {
    const [, standing] = STANDING;
    expect(entryOfferOf(numberFact(AdminOverridePolicy.FILL), standing, 7)).toEqual({ refused: null, kind: AdminOverrideKind.FILL });
    expect(entryOfferOf(numberFact(AdminOverridePolicy.FILL), null, 7)).toEqual({ refused: 'FEED_STATES_IT' });
    expect(entryOfferOf(numberFact(AdminOverridePolicy.CORRECT), null, 7)).toEqual({ refused: null, kind: AdminOverrideKind.CORRECTION });
    expect(entryOfferOf(numberFact(AdminOverridePolicy.FILL), null, null)).toEqual({ refused: null, kind: AdminOverrideKind.FILL });
  });
});
