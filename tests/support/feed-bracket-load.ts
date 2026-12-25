/**
 * A bracket as its feed loads it (#3265, #3290): every bracket load is a feed's, a test event's
 * from its loaded documents, so a test's matches go in as the test data provider's, with no Game 1
 * provider id, matched by place.
 *
 * Test code only.
 */
import type { FeedBracketWrite, SportEventRoundMatchWrite } from '@poolmaster/shared/db';
import { ProviderCode } from '@poolmaster/shared/domain';
import type { BracketMatchInput, FeedBracketLoad } from '../../packages/core-api/src/modules/events/sport-event-bracket-service';

export function feedLoad(matches: readonly BracketMatchInput[], providerCode: ProviderCode = ProviderCode.TEST_DATA): FeedBracketLoad {
  return { providerCode, matches: matches.map((match) => ({ ...match, gameOneExternalId: null })) };
}

/**
 * Matches as the repository takes a feed's bracket write (#3872): the test data provider's, each
 * Game 1 with no provider id, as `feedLoad` hands them on once the service has placed them.
 */
export function feedWrite(matches: readonly SportEventRoundMatchWrite[], providerCode: ProviderCode = ProviderCode.TEST_DATA): FeedBracketWrite {
  return { providerCode, matches: matches.map((match) => ({ ...match, gameOneExternalId: null })) };
}
