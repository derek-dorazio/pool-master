import { displayString, type DisplayStringValues, sportWord } from '@poolmaster/shared/display-strings';
import { formatParticipantStatusLabel, type Sport, type SportNoun, sportNoun } from '@poolmaster/shared/domain';
import type { ContestDto } from '@/lib/api';
import type { SelectionParticipant } from './contest-entry-selection';

/**
 * "team" in basketball, "golfer" in golf: what a roster contest's screens call one pick. It is the
 * sport's word, so a contest whose events are not listed keeps it. A contest with no sport reads
 * the generic word: every contest created today runs on an event and so has a sport; this is the
 * reading of the `sport: null` the contest contract still allows.
 */
export function contestRosterParticipantNoun(contest: Pick<ContestDto, 'sport' | 'sportEvents'>): SportNoun {
  return sportNoun(contest.sport ?? null, 'participant');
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

/**
 * The moment a contest's first match starts, read after "the": "first kickoff" in American
 * football, "first match" in tennis, "first game" for a contest with no sport.
 */
export function contestEventStart(sport: Sport | null | undefined): string {
  return sport ? sportWord(sport, 'eventStart') : displayString('word.firstGame');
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
  return participant.status ? formatParticipantStatusLabel(participant.status, sport) : displayString('page.contests.sportUnavailable');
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
