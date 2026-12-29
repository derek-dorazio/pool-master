import { type DisplayStringValues, displayString, sportWord } from '@poolmaster/contract/display-strings';
import { formatParticipantStatusLabel, type Sport, type SportNoun, sportNoun } from '@poolmaster/contract';
import type { ContestDto } from '@/lib/api';
import type { SelectionParticipant } from './contest-entry-selection';

/** "player": one of a team's own, whatever the sport calls its competitors. */
export function playerNoun(): SportNoun {
  return { one: displayString('word.player', { count: 1 }), many: displayString('word.player', { count: 2 }) };
}

/**
 * "team" in basketball, "golfer" in golf, "player" in a contest that picks players (#4105): what a
 * roster contest's screens call one pick, from the entry to the leaderboard's heads. It is the
 * sport's word unless the contest read says players, so a contest whose events are not listed keeps it. A contest with no sport reads
 * the generic word: every contest created today runs on an event and so has a sport; this is the
 * reading of the `sport: null` the contest contract still allows.
 */
export function contestRosterParticipantNoun(contest: Pick<ContestDto, 'picksPlayers' | 'sport'>): SportNoun {
  return contest.picksPlayers ? playerNoun() : sportNoun(contest.sport ?? null, 'participant');
}

/** "golfer" for a golf contest, "horse" for a horse race: the contest's sport's word for a participant. */
export function contestParticipantNoun(sport: Sport | null | undefined): SportNoun {
  return sportNoun(sport ?? null, 'participant');
}

/**
 * What a contest's sport calls one match: "match" in tennis, "game" in basketball (#704). A
 * contest with no sport says "game".
 */
export function contestMatchNoun(sport: Sport | null | undefined): SportNoun {
  return sport ? sportNoun(sport, 'match') : sportNoun(null, 'game');
}

/** What a match's score counts, as a tiebreaker reads it: "sets" in tennis, "points" wherever the sport names none. */
export function contestScoreUnit(sport: Sport | null | undefined): string {
  return sportWord(sport ?? null, 'scoreUnit');
}

/**
 * Why a participant cannot be picked, in the contest's sport's words: "Withdrawn" for a golfer,
 * "Scratched" for a horse.
 */
export function unavailableParticipantLabel(participant: SelectionParticipant, sport: Sport | null): string {
  return formatParticipantStatusLabel(participant.status, sport);
}

/** A participant as the room names it: "(1) Duke" when the event seeds its field (#701), else the name. */
export function selectionParticipantLabel(participant: Pick<SelectionParticipant, 'participantName' | 'seedNumber'>) {
  return participant.seedNumber === null
    ? participant.participantName
    : `(${participant.seedNumber}) ${participant.participantName}`;
}

/** The sport's words a game-picks screen's error wording takes (#700). */
export function gamePickErrorValues(sport: Sport | null | undefined): DisplayStringValues {
  const match = contestMatchNoun(sport);
  return {
    match: match.one,
    matches: match.many,
    participant: contestParticipantNoun(sport).one,
    scoreUnit: contestScoreUnit(sport),
  };
}
