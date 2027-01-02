import type { CreateContestSetUpResponse } from '@poolmaster/shared/dto';

/**
 * Every start Create contest's Set up offers on the event it answers for (#4569), one row each,
 * with what its preset and contest type say of it: what a test that makes a contest sends.
 * Contest types that wait have no start and no row; a test of a wait reads `contestTypes`.
 */
export function setUpStartsOf({ contestTypes, event }: CreateContestSetUpResponse) {
  return contestTypes.flatMap(({ contestType, existingContestId, needsGame, presets }) => presets.flatMap(({ isDefault, starts, templateId, templateKey }) => (
    starts.map((start) => ({ ...start, contestType, existingContestId, isDefault, needsGame, sportEventId: event.sportEventId, templateId, templateKey }))
  )));
}
