/**
 * The prediction-engine seam (#716): what differs between the contest types of a PREDICTION
 * contest, whose entries pick the winners of an event's games instead of a lineup.
 *
 * `PredictionService` is the one shared handler. It owns what every prediction type does the same
 * way: auth and entry ownership, which games an event has, that a pick names a team in its game,
 * the week's draft and submitted status, and persistence. An engine supplies its pick window, which
 * teams each game offers the entry, the rules on the values a pick carries, and on a week that may
 * be submitted.
 */

import {
  compareMatchPlaces,
  type ContestScoring,
  type ContestRules,
  type PredictionContestType,
  type SportEventRoundMatchResults,
  type SurvivorWeekOutcome,
} from '@poolmaster/shared/domain';
import type { PickWindow } from '../../contests/entry-window';
import type { BracketScore, FedSeat, PredictedSides } from '../../scoring-families/head-to-head/bracket-picks';
import type { ReseedBye } from '../../events/bracket-reseed';

/** What a pick screen's game is ordered by: its kickoff and its place in the event. */
export interface PickScreenGameOrder {
  kickoff: Date;
  match: Pick<SportEventRoundMatchResults, 'roundNumber' | 'matchNumber'>;
}

/** A bracket's games in bracket order: round, then match. */
export function byBracketPlace(left: PickScreenGameOrder, right: PickScreenGameOrder): number {
  return compareMatchPlaces(left.match, right.match);
}

/** A week's games as a schedule lists them: by kickoff, then by place. */
export function byKickoffThenPlace(left: PickScreenGameOrder, right: PickScreenGameOrder): number {
  return left.kickoff.getTime() - right.kickoff.getTime() || compareMatchPlaces(left.match, right.match);
}

/** What stops a week's picks being submitted. */
export const PredictionIssueKind = {
  /** A game of the week has no pick. */
  WEEK_INCOMPLETE: 'WEEK_INCOMPLETE',
  /** A confidence pool's values are not 1 to the week's game count, each used once. */
  CONFIDENCE_INVALID: 'CONFIDENCE_INVALID',
  /** No guess of the tiebreaker game's total points: a bracket's final (#721), a week's last game (#717). */
  TIEBREAKER_MISSING: 'TIEBREAKER_MISSING',
  /** A survivor week (#719) has other than one pick: the event's first round needs one, and any round holds at most one. */
  ONE_PICK_REQUIRED: 'ONE_PICK_REQUIRED',
  /** A survivor pick names a team the entry picked in another week or round. */
  TEAM_ALREADY_USED: 'TEAM_ALREADY_USED',
  /** A survivor entry is out, so it plays no later week. */
  ENTRY_ELIMINATED: 'ENTRY_ELIMINATED',
} as const;
export type PredictionIssueKind = (typeof PredictionIssueKind)[keyof typeof PredictionIssueKind];

export type PredictionIssue =
  | { kind: typeof PredictionIssueKind.WEEK_INCOMPLETE; pickedCount: number; gameCount: number }
  | { kind: typeof PredictionIssueKind.CONFIDENCE_INVALID }
  | { kind: typeof PredictionIssueKind.TIEBREAKER_MISSING }
  | { kind: typeof PredictionIssueKind.ONE_PICK_REQUIRED; pickedCount: number }
  | { kind: typeof PredictionIssueKind.TEAM_ALREADY_USED; sportEventParticipantId: string }
  | { kind: typeof PredictionIssueKind.ENTRY_ELIMINATED };

/**
 * What the entry's earlier weeks leave it for this one (#719): the teams it has used, by
 * participant, and whether it is already out. Read only for an engine that `readsEarlierWeeks`.
 */
export interface PredictionSeason {
  /** The teams, by participant, the entry picked in the other weeks it submitted, each to the week (its covered slot) it was picked in. This event's own rounds are read from its picks. */
  usedTeamSlots: ReadonlyMap<string, string>;
  /** The week's place in the contest (1 for its first week) that put the entry out, compared with `weekNumberOfSlot`; null while it stands. */
  eliminatedInWeek: number | null;
  /** The week that put the entry out, by its covered slot, named in `slotWeeks` (#2634); null while it stands. */
  eliminatedInSlotId: string | null;
  /** Each field row of this week's event, by id, to its participant. */
  participantIdOf: ReadonlyMap<string, string>;
  /**
   * Each game of the event in a slot the contest covers, by match id, to that slot's
   * `contestSeasonSlotId`: each covered slot is a week (#785, #2016). A game in a slot the contest
   * leaves out (a play-in) has none.
   */
  slotOfGame: ReadonlyMap<string, string>;
  /** The event's first covered slot, whose pick submitting the event needs; null when it covers none yet. */
  firstSlotId: string | null;
  /** Each of the event's covered slots to its week number in the contest (#2016). */
  weekNumberOfSlot: ReadonlyMap<string, number>;
  /** The event's weeks in play order, each named and flagged as the survivor season decides (#2016). */
  slotWeeks: readonly SurvivorSlotWeek[];
  /** The week number of the event's first covered slot. */
  firstWeekNumber: number;
  /**
   * The entry's outcome for each of the event's covered slots, as its season decides it (#1992): a
   * lost week is LIFE_LOST while the entry keeps a life, ELIMINATED when it was its last. Null for
   * a week that has not started, is cancelled, or comes after the entry went out.
   */
  outcomeOfSlot: ReadonlyMap<string, SurvivorWeekOutcome | null>;
}

/** One of an event's survivor weeks as its pick screen names it (#2016). */
export interface SurvivorSlotWeek {
  contestSeasonSlotId: string;
  weekNumber: number;
  name: string;
  roundOfEvent: boolean;
}

/**
 * One pick as the week's rules read it: the team it says wins (#2016: no tie picks), or in a
 * bracket the play-in-fed seat it says wins (10h.2f.2). Exactly one is set.
 */
export interface WeekPrediction {
  sportEventRoundMatchId: string;
  sportEventParticipantId: string | null;
  fedSeasonSeatId: string | null;
  confidence: number | null;
}

/** Each game's teams the entry may pick, by match id, and which of its picks stand. */
export interface ResolvedPicks<Pick extends WeekPrediction> {
  sides: Map<string, PredictedSides>;
  /** The picks that stand. */
  kept: Pick[];
  /** The picks that do not: a team its game does not offer the entry. */
  stranded: Pick[];
}

/** How an entry's picks score against the results so far: its points and each pick's outcome. */
export type PicksScore = BracketScore;

export interface PredictionEngine {
  readonly contestType: PredictionContestType;
  /** When a pick closes and is revealed to the league: at its game's kickoff, or at the event's start. */
  readonly pickWindow: PickWindow;
  /** One pick per round of the event (survivor: a week, or a playoff round) rather than one per game: a new pick replaces the entry's other one in its round. */
  readonly onePickPerRound: boolean;
  /** Whether the week's rules read the entry's earlier weeks of the contest (survivor's used teams and elimination). */
  readonly readsEarlierWeeks: boolean;
  /**
   * Whether a pick on a game the feed postpones, or moves to another slot, is voided (#2016): a
   * weekly pool's game may never be played in its week, so its picks count for nothing and the
   * game is no pick of the week. A bracket's postponed game is still played, so its picks stand.
   */
  readonly voidsPicksOfUnplayedGames: boolean;

  /**
   * The order the pick screen lists a week's games in (#3140), which the API sends and a client
   * keeps: a bracket by its place (round, then match), a weekly pool by kickoff, then place.
   */
  readonly compareGames: (left: PickScreenGameOrder, right: PickScreenGameOrder) => number;

  /**
   * The game whose total points the entry's tiebreaker guesses (#717): the game its slot names as
   * the slot's tiebreaker (#2048), a bracket's from its FINAL slot; null while there is none. The
   * tiebreaker locks, and is revealed, with that game's pick, and every entry gives one to submit.
   */
  tiebreakerGame(input: { games: readonly SportEventRoundMatchResults[] }): SportEventRoundMatchResults | null;

  /**
   * The teams each game offers the entry, and which of its picks stand: the game's own two teams
   * in a weekly pool, the entry's earlier picks in a bracket. A pick that does not stand is cleared
   * when it was already saved, and refused when it is being saved.
   */
  resolvePicks<Pick extends WeekPrediction>(input: {
    games: readonly SportEventRoundMatchResults[];
    predictions: readonly Pick[];
    seedOf: ReadonlyMap<string, number | null>;
    /** The field rows withdrawn after the draw (#704), out of their games. */
    withdrawn: ReadonlySet<string>;
    /** The first-round sides a play-in feeds (10h.2f.2), each picked as its seat; empty without play-in links. */
    fedSeats: readonly FedSeat[];
    /** The teams seated to enter a reseeded round on no match of it (#2749, `reseedByesOf`); empty without seats. */
    reseedByes: readonly ReseedBye[];
  }): ResolvedPicks<Pick>;

  /**
   * Whether one pick may carry `confidence` in a week whose values run 1 to `confidenceCount`
   * (`contestConfidenceGames`, #2674): null or a value the contest's rules allow. Saving a pick is
   * refused otherwise; a repeated value is allowed until submit, so values can be swapped one pick
   * at a time.
   */
  acceptsConfidence(input: {
    configuration: ContestRules | undefined;
    confidence: number | null;
    confidenceCount: number;
  }): boolean;

  /**
   * The confidence values a pick may carry in a week whose values run 1 to `confidenceCount`,
   * largest first (#2629): what the pick screen offers, without the values the entry's voided picks
   * keep (#2674). Empty where picks carry none.
   */
  confidenceValues(input: { configuration: ContestRules | undefined; confidenceCount: number; heldConfidences: readonly number[] }): number[];

  /**
   * How the entry's standing picks score against the games' results so far, under the contest's
   * rules and scoring; null where they cannot score it.
   */
  scorePicks(input: {
    configuration: ContestRules | undefined;
    games: readonly SportEventRoundMatchResults[];
    predictions: readonly WeekPrediction[];
    seedOf: ReadonlyMap<string, number | null>;
    withdrawn: ReadonlySet<string>;
    fedSeats: readonly FedSeat[];
    /** The contest's scoring: a bracket's knockout points, a pick'em's correct-pick settings. */
    scoring: ContestScoring | null;
  }): PicksScore | null;

  /** Everything that stops the week being submitted, empty when it may be. */
  findWeekIssues(input: {
    configuration: ContestRules | undefined;
    gameMatchIds: readonly string[];
    predictions: readonly WeekPrediction[];
    /**
     * A confidence week's values run 1 to this count (#2674): its games and its covered games
     * postponed or moved away.
     */
    confidenceCount: number;
    /** The values the entry's voided picks keep (#2674): no other pick may take one. */
    heldConfidences: readonly number[];
    /** The entry's other weeks; null or left out for an engine that does not read them. */
    season?: PredictionSeason | null;
  }): PredictionIssue[];
}
