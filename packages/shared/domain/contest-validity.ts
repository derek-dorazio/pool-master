import { ContestBoard, ContestEntryMethod, ContestFormat, ContestType } from '@poolmaster/contract';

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
 * The contest format each contest type plays (#716): a roster type picks field members, a
 * prediction type picks the winners of games, and squares (#711) claims boxes of a grid on one
 * game. A contest's two values always agree.
 */
export const CONTEST_FORMAT_BY_CONTEST_TYPE = {
  [ContestType.TIERED]: ContestFormat.ROSTER,
  [ContestType.BUDGET_PICK]: ContestFormat.ROSTER,
  [ContestType.RANDOM_DRAW]: ContestFormat.ROSTER,
  [ContestType.PICK_EM]: ContestFormat.PREDICTION,
  [ContestType.BRACKET]: ContestFormat.PREDICTION,
  [ContestType.SURVIVOR]: ContestFormat.PREDICTION,
  [ContestType.SQUARES]: ContestFormat.SQUARES,
  [ContestType.CLUTCH_CARD]: ContestFormat.ROSTER,
} as const satisfies Record<ContestType, ContestFormat>;

/**
 * What each contest type's board is (#4377), and with it which leaderboard it has: a type whose
 * board is not the squares grid has the leaderboard of that kind (`leaderboardKindOf`).
 */
const BOARD_BY_CONTEST_TYPE = {
  [ContestType.TIERED]: ContestBoard.ROSTER,
  [ContestType.BUDGET_PICK]: ContestBoard.ROSTER,
  [ContestType.RANDOM_DRAW]: ContestBoard.ROSTER,
  [ContestType.PICK_EM]: ContestBoard.PICK_EM,
  [ContestType.BRACKET]: ContestBoard.BRACKET,
  [ContestType.SURVIVOR]: ContestBoard.SURVIVOR,
  [ContestType.SQUARES]: ContestBoard.SQUARES,
  [ContestType.CLUTCH_CARD]: ContestBoard.ROSTER,
} as const satisfies Record<ContestType, ContestBoard>;

/** What a contest type's board is; the one mapping. The contest reads send it as `board`. */
export function contestBoardForContestType(contestType: ContestType): ContestBoard {
  return BOARD_BY_CONTEST_TYPE[contestType];
}

/** How an entry of each contest type is made (#4377). */
const ENTRY_METHOD_BY_CONTEST_TYPE = {
  [ContestType.TIERED]: ContestEntryMethod.LINEUP,
  [ContestType.BUDGET_PICK]: ContestEntryMethod.LINEUP,
  [ContestType.RANDOM_DRAW]: ContestEntryMethod.LINEUP,
  [ContestType.PICK_EM]: ContestEntryMethod.GAME_PICKS,
  [ContestType.BRACKET]: ContestEntryMethod.BRACKET,
  [ContestType.SURVIVOR]: ContestEntryMethod.GAME_PICKS,
  [ContestType.SQUARES]: ContestEntryMethod.BOXES,
  [ContestType.CLUTCH_CARD]: ContestEntryMethod.LINEUP,
} as const satisfies Record<ContestType, ContestEntryMethod>;

/** How an entry of a contest type is made; the one mapping. The one-contest read sends it as `entryMethod`. */
export function entryMethodForContestType(contestType: ContestType): ContestEntryMethod {
  return ENTRY_METHOD_BY_CONTEST_TYPE[contestType];
}

/** The contest types that pick field members. */
export type RosterContestType = {
  [Type in ContestType]: (typeof CONTEST_FORMAT_BY_CONTEST_TYPE)[Type] extends typeof ContestFormat.ROSTER ? Type : never
}[ContestType];
/**
 * The roster contest types by name (#3370): what the roster selection room's answer says its contest
 * type is, so a client keys its lineup rules by every roster type. `satisfies` fails to compile when
 * the mapping above gains or loses a roster type this does not match.
 */
export const RosterContestTypes = {
  TIERED: ContestType.TIERED,
  BUDGET_PICK: ContestType.BUDGET_PICK,
  RANDOM_DRAW: ContestType.RANDOM_DRAW,
  CLUTCH_CARD: ContestType.CLUTCH_CARD,
} as const satisfies { [Type in RosterContestType]: Type };
/** The contest types that pick the winners of games. */
export type PredictionContestType = {
  [Type in ContestType]: (typeof CONTEST_FORMAT_BY_CONTEST_TYPE)[Type] extends typeof ContestFormat.PREDICTION ? Type : never
}[ContestType];

/** The contest format a contest type plays; the one mapping. */
export function contestFormatForContestType(contestType: ContestType): ContestFormat {
  return CONTEST_FORMAT_BY_CONTEST_TYPE[contestType];
}

/** Whether a contest type picks games rather than a roster. */
export function isPredictionContestType(contestType: ContestType): contestType is PredictionContestType {
  return contestFormatForContestType(contestType) === ContestFormat.PREDICTION;
}

/**
 * Whether a bye counts as a win in a contest of `contestType` (#2170): it does where the contest
 * scores the teams an entry holds. A prediction contest scores its picks, and a bye is never a pick.
 */
export function byeCountsAsWin(contestType: ContestType): boolean {
  return !isPredictionContestType(contestType);
}

/** Whether the contest type picks a lineup from the field: neither a prediction type nor squares. */
export function isRosterContestType(contestType: ContestType): contestType is RosterContestType {
  return contestFormatForContestType(contestType) === ContestFormat.ROSTER;
}
