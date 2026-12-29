/**
 * The order an event's games are listed in: round first, then the match's number within its round
 * (#2161). The events owner's, written for a reader that lists its own rows by the game each is on
 * (its `sportEventRoundMatch`), such as an entry's game picks.
 * Don't use for: which game kicks off first; a game's start is asked of the events owner.
 */
export const BY_MATCH_LIST_ORDER = [
  { sportEventRoundMatch: { sportEventRound: { roundNumber: 'asc' as const } } },
  { sportEventRoundMatch: { matchNumber: 'asc' as const } },
];
