import { ContestFormat, ContestType } from '@poolmaster/contract';
import type { ContestTypeDefinition, PredictionContestTypeDefinition, RosterContestType, RosterContestTypeDefinition } from './contest-type-definition';

/**
 * The contest formats an event's games allow, by whether it plays matches (#2008): a field is
 * picked from, while games between two sides can also be predicted or played as squares.
 */
const VALID_CONTEST_FORMATS = {
  playsMatches: [ContestFormat.ROSTER, ContestFormat.PREDICTION, ContestFormat.SQUARES],
  fieldOnly: [ContestFormat.ROSTER],
} as const satisfies Record<string, readonly ContestFormat[]>;

/** Whether a contest of this format can be played on an event, by whether the event plays matches (`eventPlaysMatches`). */
export function isContestFormatValidForEvent(playsMatches: boolean, contestFormat: ContestFormat): boolean {
  return (VALID_CONTEST_FORMATS[playsMatches ? 'playsMatches' : 'fieldOnly'] as readonly ContestFormat[]).includes(contestFormat);
}

/**
 * The roster contest types by name (#3370): what the roster selection room's answer says its contest
 * type is, so a client keys its lineup rules by every roster type. `satisfies` fails to compile when
 * the definitions gain or lose a roster type this does not match.
 */
export const RosterContestTypes = {
  TIERED: ContestType.TIERED,
  BUDGET_PICK: ContestType.BUDGET_PICK,
  RANDOM_DRAW: ContestType.RANDOM_DRAW,
  CLUTCH_CARD: ContestType.CLUTCH_CARD,
} as const satisfies { [Type in RosterContestType]: Type };

/** Whether a contest type picks games rather than a roster, by its definition; its `code` then picks a prediction engine. */
export function isPredictionContestType(definition: ContestTypeDefinition): definition is PredictionContestTypeDefinition {
  return definition.contestFormat === ContestFormat.PREDICTION;
}

/**
 * Whether a bye counts as a win in a contest of this type (#2170): it does where the contest
 * scores the teams an entry holds. A prediction contest scores its picks, and a bye is never a pick.
 */
export function byeCountsAsWin(definition: ContestTypeDefinition): boolean {
  return !isPredictionContestType(definition);
}

/** Whether the contest type picks a lineup from the field, by its definition: neither a prediction type nor squares. */
export function isRosterContestType(definition: ContestTypeDefinition): definition is RosterContestTypeDefinition {
  return definition.contestFormat === ContestFormat.ROSTER;
}
