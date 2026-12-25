/**
 * A feed's write of a Game's kickoff, periods or scores that reaches no admin override (#3281, #3284): what a
 * test hands `applySync` when it writes a Game as a sync would and no override is in play.
 */
import type { AdminFieldFactsWrite, FedFieldFactsWrite } from '@poolmaster/shared/db';
import { ProviderCode, type FactSource, type FedFactsWrite } from '@poolmaster/shared/domain';

/** The feed writing: the one provider the tests sync from. */
export const FEED_SOURCE = { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE } as const satisfies FactSource;

/** A root admin's entry on a synced Game, with its note. */
export const ADMIN_SOURCE = { kind: 'ADMIN', userId: '00000000-0000-4000-8000-00000000a001', note: 'The league corrected the scoreboard.' } as const satisfies FactSource;

export const FED_FACTS: FedFactsWrite = {
  source: FEED_SOURCE,
  at: new Date('2027-01-01T00:00:00.000Z'),
  overrideEffects: [],
};

/** A root admin's hand save of field rows' ranking, seed, odds or status (#3286, #3870). */
export const ADMIN_FIELD_FACTS: AdminFieldFactsWrite = {
  source: ADMIN_SOURCE,
  at: new Date('2027-01-01T00:00:00.000Z'),
  overrideEffects: [],
};

/** A feed's write of field rows that reaches no admin override (#3286). */
export const FED_FIELD_FACTS: FedFieldFactsWrite = {
  source: FEED_SOURCE,
  at: new Date('2027-01-01T00:00:00.000Z'),
  overrideEffects: [],
};
