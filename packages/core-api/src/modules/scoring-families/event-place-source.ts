/**
 * Whether an event's place is fed (#3284; rules/domain-model-conventions-rules.md §17 *Real-world
 * facts are fed or entered, never inferred*): the one answer the place entry's offer, the entry
 * itself and the stroke play standings write all read. A place the feed states is a fact a root
 * admin may correct over it (FIELD_ROW_PLACE); a place worked out from results is not, since the
 * fix is to correct the result it is worked out from.
 *
 * Fed by scoring family, exhaustively over `ScoringFamily`, so a family added to the enum must say
 * where its event places come from: a stroke play feed states each golfer's place on its leaderboard
 * (#2352, ties and playoffs included), while a race's places follow its finish positions and a
 * bracket's from its results (`RaceResultService`, `MatchResultService`). A test event's places are
 * always worked out, from the admin's own results (#246). This is a rule about where our columns'
 * values come from, never about a sport or a league.
 *
 * Kept apart from the family modules, as `golf-round-scores.ts` is: the stroke play results service
 * reads it, and the stroke-play module builds that service.
 */
import { ScoringFamily } from '@poolmaster/shared/domain';
import type { ScoringFamilyEvent } from './scoring-family-module';

const FEED_STATES_PLACE: Readonly<Record<ScoringFamily, boolean>> = {
  [ScoringFamily.STROKE_PLAY]: true,
  [ScoringFamily.FINISH_POSITION]: false,
  [ScoringFamily.HEAD_TO_HEAD]: false,
};

/** Whether the event's place is fed: an event a feed syncs, of a scoring family whose feed states its places. */
export function eventPlaceIsFed(event: Pick<ScoringFamilyEvent, 'scoringFamily'>, { isTestEvent }: { isTestEvent: boolean }): boolean {
  return !isTestEvent && FEED_STATES_PLACE[event.scoringFamily];
}
