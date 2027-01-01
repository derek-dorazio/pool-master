import type { ContestBoard, ContestEntryMethod, ContestFormat, ContestType } from '@poolmaster/contract';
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
}

/** The contest types whose definition says `contestFormat`, read from the list's type: no second list. */
type ContestTypeOfFormat<Format extends ContestFormat> = {
  [Type in ContestType]: (typeof CONTEST_TYPE_DEFINITIONS)[Type]['contestFormat'] extends Format ? Type : never
}[ContestType];

/** The contest types that pick field members. */
export type RosterContestType = ContestTypeOfFormat<typeof ContestFormat.ROSTER>;
/** The contest types that pick the winners of games. */
export type PredictionContestType = ContestTypeOfFormat<typeof ContestFormat.PREDICTION>;

/** The definition of a roster contest type: its `code` picks a selection engine. */
export type RosterContestTypeDefinition = ContestTypeDefinition & { readonly code: RosterContestType; readonly contestFormat: typeof ContestFormat.ROSTER };
/** The definition of a prediction contest type: its `code` picks a prediction engine. */
export type PredictionContestTypeDefinition = ContestTypeDefinition & { readonly code: PredictionContestType; readonly contestFormat: typeof ContestFormat.PREDICTION };
