/**
 * A feed's write of a Game's kickoff or periods that reaches no admin override (#3281): what a
 * test hands `applySync` when it writes a Game as a sync would and no override is in play.
 */
import { ProviderCode, type EnterableFactsWrite } from '@poolmaster/shared/domain';

export const FED_FACTS: EnterableFactsWrite = {
  source: { kind: 'FEED', providerCode: ProviderCode.BALLDONTLIE },
  at: new Date('2027-01-01T00:00:00.000Z'),
  overrideEffects: [],
};
