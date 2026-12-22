/**
 * A feed's write of a Game's kickoff, periods or scores that reaches no admin override (#3281, #3284): what a
 * test hands `applySync` when it writes a Game as a sync would and no override is in play.
 */
import type { AdminFieldFactsWrite, FedFieldFactsWrite } from '@poolmaster/shared/db';
import { ProviderCode, type EnterableFactsWrite, type FactSource } from '@poolmaster/shared/domain';

/** The feed writing: the one provider the tests sync from. */
export const FEED_SOURCE = { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE } as const satisfies FactSource;

/** A root admin writing a test event's kickoff or period score through a test-event route. */
export const TEST_DATA_SOURCE = { kind: 'TEST_DATA', userId: '00000000-0000-4000-8000-00000000a001' } as const satisfies FactSource;

/** A root admin's entry on a synced Game, with its note. */
export const ADMIN_SOURCE = { kind: 'ADMIN', userId: '00000000-0000-4000-8000-00000000a001', note: 'The league corrected the scoreboard.' } as const satisfies FactSource;

export const FED_FACTS: Extract<EnterableFactsWrite, { source: { kind: 'FEED' } }> = {
  source: FEED_SOURCE,
  at: new Date('2027-01-01T00:00:00.000Z'),
  overrideEffects: [],
};

/** A hand save of field rows' ranking, seed, odds or status on a test event (#3286). */
export const TEST_DATA_FIELD_FACTS: AdminFieldFactsWrite = {
  source: TEST_DATA_SOURCE,
  at: new Date('2027-01-01T00:00:00.000Z'),
  overrideEffects: [],
};

/** A feed's write of field rows that reaches no admin override (#3286). */
export const FED_FIELD_FACTS: FedFieldFactsWrite = {
  source: FEED_SOURCE,
  at: new Date('2027-01-01T00:00:00.000Z'),
  overrideEffects: [],
};
