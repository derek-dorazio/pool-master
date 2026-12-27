import type { BracketTeam, SportEventParticipantView } from '@poolmaster/shared/db';
import type { LeaderboardFieldReads } from '../../packages/core-api/src/modules/events/event-field-reader';

/** A field row as a bracket reads its team: its name, seed and status. */
export function bracketTeamOf({ entry: { id, sportEventId, participantId, status, seedNumber }, participant: { name } }: SportEventParticipantView): BracketTeam {
  return { id, sportEventId, participantId, status, seedNumber, name };
}

/**
 * An event's field reads as a test double: every read of its field answers from `field`, every read
 * of its players from `players`, and the batched reads are the reads they batch.
 */
export function fieldReads(
  field: LeaderboardFieldReads['leaderboardField'],
  // A test's events hold no player rows unless it gives a Clutch Card's (#2030).
  players: LeaderboardFieldReads['leaderboardPlayers'] = async () => [],
): LeaderboardFieldReads {
  const reads: LeaderboardFieldReads = {
    leaderboardField: field,
    scoringField: field,
    leaderboardPlayers: players,
    scoringPlayers: (sportEventId) => players(sportEventId, []),
    bracketTeams: async (sportEventId) => (await field(sportEventId)).map(bracketTeamOf),
    batchedForLeaderboards: () => reads,
  };
  return reads;
}
