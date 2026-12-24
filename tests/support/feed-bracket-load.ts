/**
 * A bracket as its feed loads it (#3265, #3290): every bracket load is a feed's, a test event's
 * from its loaded documents, so a test's matches go in as the test data provider's, with no Game 1
 * provider id, matched by place.
 *
 * Test code only.
 */
import { ProviderCode } from '@poolmaster/shared/domain';
import type { BracketMatchInput, FeedBracketLoad } from '../../packages/core-api/src/modules/events/sport-event-bracket-service';

export function feedLoad(matches: readonly BracketMatchInput[], providerCode: ProviderCode = ProviderCode.TEST_DATA): FeedBracketLoad {
  return { providerCode, matches: matches.map((match) => ({ ...match, gameOneExternalId: null })) };
}
