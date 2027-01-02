import type { ContestBoard, ContestEntryMethod, ContestFormat, ContestType, EnteredBy, LineupValue, PickPreviewRefusal, PickWindow, TiebreakerKind, TierSetKind } from '@poolmaster/contract';
// Type only: the list's value is the static adapter's to load (`static-data/README.md`).
import type { CONTEST_TYPE_DEFINITIONS } from './static-data/contest-type-definition';

/**
 * What a contest type is: one object per `ContestType`, holding every fact that is true of the
 * type itself and changes only with a deployment (#4419;
 * `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
 * through a port*). The first of three levels, and no name is shared between them:
 *
 * 1. `ContestTypeDefinition`: what a type is. Fixed in code, the same for every league.
 * 2. `ContestConfigTemplate`: a setup we ship for one sport league, by migration.
 * 3. `ContestConfiguration`: one contest's own settings, copied from a template and then the
 *    commissioner's.
 *
 * A definition holds nothing a template or a commissioner can set, and no words a member reads
 * (those are display strings keyed by the code).
 *
 * How code gets one: something that has a type carries it (`Contest.typeDefinition`,
 * `ContestConfigTemplate.typeDefinition`, attached by the adapter that builds it), and a function
 * takes `Pick<Contest, 'typeDefinition'>` or the definition itself. Code that holds only a code
 * asks `ContestTypeDefinitionReader` in its service. Nothing else looks a fact up by type: no
 * `Record<ContestType, …>`, no `switch` on the type that answers data.
 *
 * To add a fact: add the field here, and the compiler names every entry of the list that lacks it.
 */
export interface ContestTypeDefinition {
  /** Which contest type this is. The key a table, a job payload and the API hold; never the definition. */
  readonly code: ContestType;
  /** What the type is, in English, for agents and root admins. Not a display string: no member reads it. */
  readonly description: string;
  /**
   * The contest format the type plays (#716): a roster type picks field members, a prediction
   * type picks the winners of games, and squares (#711) claims boxes of a grid on one game. Which
   * events a format fits is `isContestFormatValidForEvent`.
   */
  readonly contestFormat: ContestFormat;
  /**
   * What the type's board is (#4377), and with it which leaderboard it has: a type whose board is
   * not the squares grid has the leaderboard of that kind (`leaderboardKindOf`).
   */
  readonly board: ContestBoard;
  /** How an entry of the type is made (#4377): a lineup, game picks, a bracket or boxes. */
  readonly entryMethod: ContestEntryMethod;
  /**
   * Whether the type's members choose their own picks (#2698): false for a random draw, whose draw
   * deals each entry its picks, so its members only enter. The contest read sends it as
   * `membersPick`, and the web words its way in from it ("Make your picks" or "Join the draw").
   */
  readonly membersPick: boolean;
  /**
   * What makes a team entered in a contest of the type while it takes entries (#4151): the one rule
   * the contest page's entered count, the commissioner's "Yet to enter" and the entry reminder go
   * by. Whether one entry has entered is `hasEntered`.
   */
  readonly enteredBy: EnteredBy;
  /**
   * Whether the type's entries pick players (#2025, #2026): a Clutch Card picks players of the teams
   * still playing. A league with an active template of such a type builds player field rows and
   * reads box scores for the slots such a contest covers. The contest read sends it as
   * `picksPlayers`.
   */
  readonly picksPlayers: boolean;
  /**
   * Which tier set the type picks from (#2044, #2030): a tiered roster by tier and a budget pick by
   * price from its slot's FIELD set (teams, or individuals), a Clutch Card one player a tier from
   * its slot's PLAYER set. Null for a type that reads no tiers or prices.
   */
  readonly tierSetKind: TierSetKind | null;
  /**
   * What an entry of the type picks by (#2030, #3075): TIER, a set number from each tier of its
   * set, so its rules name `picksPerTier` and it can be picked only from a set in tiers; PRICE,
   * under its set's salary cap, so its set must be priced. Null for a type whose picks read
   * neither. `tierSetKind` says which set it is.
   */
  readonly picksBy: LineupValue | null;
  /**
   * The tier or price each pick shows beside it on a lineup (#3140); null for a type whose picks
   * show neither. Not `picksBy`: a Clutch Card picks by tier and shows none.
   */
  readonly lineupValueShown: LineupValue | null;
  /**
   * The tiebreaker the type's ranking reads (#2018): the winning score to par for a roster, a
   * game's total points for pick'em and a bracket, which have a tiebreaker Game. Null for a type
   * whose ranking reads none. The event's scoring family has to supply it too
   * (`tiebreakerKindIsRead`).
   */
  readonly tiebreakerKind: TiebreakerKind | null;
  /**
   * Whether a final contest of the type ranks its entries (#711, #2022): true for every type but
   * squares, which has winning boxes and no finishing order. A type that ranks none writes no
   * finishes, never counts in a championship, is no run of a perpetual trophy, and has no
   * standings to email.
   */
  readonly ranksEntries: boolean;
  /**
   * Whether a pick on a game the feed postpones, or moves to another slot, is voided (#2016): a
   * weekly pool's game may never be played in its week, so its picks count for nothing and the
   * game is no pick of the week. False for a bracket, whose postponed game is still played, so its
   * picks stand, and for a type that picks no games.
   */
  readonly voidsPicksOfUnplayedGames: boolean;
  /**
   * Whether an entry makes one pick a round (a survivor's week, or a playoff round) rather than one
   * per game: a new pick replaces the entry's other one in its round.
   */
  readonly onePickPerRound: boolean;
  /**
   * When the type's picks close, and are revealed to the league (#716, #4573): all at the event's
   * start, or each at its own game's. Not `picksSlotBySlot`: that says an entry has a week of its
   * own, this says when the picks in it close, and a weekly pool could close them all together.
   * Null for a type with no picks: squares' boxes close with the contest. Nobody picks in a random
   * draw: the event's start is the latest its draw runs, and its teams show as soon as it is drawn.
   */
  readonly pickWindow: PickWindow | null;
  /**
   * Whether an entry's earlier weeks bear on its picks of this one (#719, #4573): a survivor can't
   * use a team again, and is out once it has no lives left. Not `picksSlotBySlot`, as a pick'em
   * week stands alone, nor `onePickPerRound`, as a type could take one pick a week of any team.
   */
  readonly readsEarlierWeeks: boolean;
  /**
   * Whether the type may cover a whole Season (`SEASON` coverage, #2971): every listed slot of its
   * Season, across competitions, in play order. A random draw deals the Season's teams before the
   * first covered slot, and each scores slot by slot until it is out. Survivor and pick'em take each
   * covered slot as a week, whichever competition holds it. A tiered or budget roster (#3075) is
   * picked once, from the set of the first covered slot, which must value exactly the Season's teams
   * (`seasonPoolOf`). A bracket, squares and a Clutch Card each need one event's bracket, game or
   * player set.
   */
  readonly allowsSeasonCoverage: boolean;
  /**
   * Whether a contest of the type covers exactly one event, so its events never change. A random
   * draw deals one event's field, a bracket (#721) is one knockout picked to its final, squares
   * (#711) is played on one game, and a Clutch Card covers slots of one event (#2030).
   */
  readonly coversOneEvent: boolean;
  /**
   * Whether the type's entries pick and submit slot by slot (#2016): each covered slot then has an
   * entry row and a pick window of its own (pick'em weeks, survivor weeks). Otherwise an entry has
   * one row, for the first covered slot, standing for the whole contest, and the contest has one
   * window over all its slots.
   */
  readonly picksSlotBySlot: boolean;
  /**
   * Whether a contest of the type is played on one game of its event (#711, #4378): squares, whose
   * grid is that game's score. Three things follow. The commissioner chooses the game as they
   * create it: Create contest refuses one without it, and any other type with one. The contest
   * closes at that game's lock and goes live then, which can be days into the event, so an event
   * under way may still take one. And it settles on that game, not when its slot finishes. Every
   * other type plays every game of the slots it covers.
   */
  readonly playedOnOneGame: boolean;
  /**
   * Whether a contest of the type has a draw the app runs at the contest's lock when its
   * commissioner has not (#4560): a squares board's row and column digits (#1760), a Sweepstakes'
   * deal (#2700). The automatic draw sweep reads only contests of such types, and each has its draw
   * in `AutomaticDraws`.
   */
  readonly hasAutomaticDraw: boolean;
  /**
   * Whether a contest of the type is due its draw as soon as it is full, before its lock (#1760):
   * a squares grid with every box claimed (`isSquaresGridFull`) can take no more, so it draws. A
   * type without the fact is due only at its lock.
   */
  readonly drawsWhenFull: boolean;
  /**
   * The entries-per-team limit the type fixes, or null where the commissioner sets it (#2629). A
   * squares entry is the team's boxes on one board (#711), so a second entry would double a team's
   * boxes: a squares contest takes one entry per team.
   */
  readonly fixedEntryLimit: number | null;
  /**
   * Why the type's picks are never previewed, whatever its event holds (#4378); null for a type
   * whose picks are. Whether one can be previewed on an event is `pickPreviewRefusal`.
   */
  readonly neverPreviewedReason: PickPreviewRefusal | null;
  /** What the type's own rules may be set to. What the rules schemas check, and `contestRulesLimits` sends. */
  readonly rulesLimits: ContestTypeRulesLimits;
}

/** The bounds of each rule a commissioner sets (#2107); null for a rule the contest type does not have. */
export interface ContestTypeRulesLimits {
  /** The fewest field members a budget roster may hold (#4428). */
  readonly rosterSizeMin: number | null;
  /** The most field members a budget roster may hold. */
  readonly rosterSizeMax: number | null;
  /** The most field members a draw deals one entry. */
  readonly picksPerEntryMax: number | null;
  /** The most boxes one squares entry may hold. */
  readonly maxSquaresPerEntryMax: number | null;
  /** The most lives a survivor entry may have. */
  readonly livesMax: number | null;
}

/** The contest types whose definition has `Value` as its `Fact`, read from the list's type: no second list. */
type ContestTypeWith<Fact extends keyof ContestTypeDefinition, Value> = {
  [Type in ContestType]: (typeof CONTEST_TYPE_DEFINITIONS)[Type][Fact] extends Value ? Type : never
}[ContestType];

/** The contest types that pick field members. */
export type RosterContestType = ContestTypeWith<'contestFormat', typeof ContestFormat.ROSTER>;
/** The contest types that pick the winners of games. */
export type PredictionContestType = ContestTypeWith<'contestFormat', typeof ContestFormat.PREDICTION>;
/** The contest types whose contests cover exactly one event. */
export type OneEventContestType = ContestTypeWith<'coversOneEvent', true>;
/** The contest types the app draws at their lock. */
export type AutomaticDrawContestType = ContestTypeWith<'hasAutomaticDraw', true>;

/** The definition of a roster contest type: its `code` picks a selection engine. */
export type RosterContestTypeDefinition = ContestTypeDefinition & { readonly code: RosterContestType; readonly contestFormat: typeof ContestFormat.ROSTER };
/** When a prediction contest type's picks close: every one of them has a window. */
type PredictionPickWindow = (typeof CONTEST_TYPE_DEFINITIONS)[PredictionContestType]['pickWindow'];
/** The definition of a prediction contest type: its `code` picks a prediction engine. */
export type PredictionContestTypeDefinition = ContestTypeDefinition & { readonly code: PredictionContestType; readonly contestFormat: typeof ContestFormat.PREDICTION; readonly pickWindow: PredictionPickWindow };

/** Whether `definition` is a type's whose contests cover exactly one event (`coversOneEvent`), narrowing its `code`. */
export function isOneEventContestType(definition: ContestTypeDefinition): definition is ContestTypeDefinition & { readonly code: OneEventContestType } {
  return definition.coversOneEvent;
}

/** Whether `definition` is a type's whose contests the app draws at their lock (`hasAutomaticDraw`), narrowing its `code`. */
export function hasAutomaticDraw(definition: ContestTypeDefinition): definition is ContestTypeDefinition & { readonly code: AutomaticDrawContestType } {
  return definition.hasAutomaticDraw;
}
