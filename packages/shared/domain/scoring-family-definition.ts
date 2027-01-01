import type { ScoringFamily, TiebreakerKind } from '@poolmaster/contract';

/**
 * What a scoring family is: one object per `ScoringFamily`, holding every fact that is true of the
 * family itself and changes only with a deployment (#4420;
 * `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
 * through a port*).
 *
 * How code gets one: an event holds its family's code, and the few services that need a fact of
 * the family ask `ScoringFamilyDefinitionReader` for it. What a family does (the module that
 * scores its events, when its slot's play is complete) is behaviour, kept in one registry each
 * (`MODULE_BY_SCORING_FAMILY`, `SLOT_COMPLETES`), and is not here. Nor is a fact about one sport
 * or sport league, which is a column on its row.
 *
 * To add a fact: add the field here, and the compiler names every entry of the list that lacks it.
 */
export interface ScoringFamilyDefinition {
  /** Which scoring family this is. The key a table, a job payload and the API hold; never the definition. */
  readonly code: ScoringFamily;
  /** What the family is, in English, for agents and root admins. Not a display string: no member reads it. */
  readonly description: string;
  /**
   * Whether the family's feed states a participant's place in the event (#3284). A place the feed
   * states is a fact a root admin may correct over it (FIELD_ROW_PLACE); a place worked out from
   * results is not, since the fix is to correct the result it is worked out from.
   */
  readonly feedStatesPlace: boolean;
  /**
   * Whether the family keeps its results as golf round scores, the rows a root admin's golf round
   * entry writes. An event of any other family is refused there, EVENT_SCORING_FAMILY_MISMATCH.
   */
  readonly storesGolfRoundScores: boolean;
  /**
   * Whether the family keeps its results as race results, the rows a root admin's race result
   * entry writes. An event of any other family is refused there, EVENT_SCORING_FAMILY_MISMATCH.
   */
  readonly storesRaceResults: boolean;
  /**
   * The tiebreaker fact the family's events supply (#2018): golf's winning score to par, or the
   * total points of a game between two sides. Null for a family that supplies none. A contest type
   * ranks by it only when its own `tiebreakerKind` is the same (`tiebreakerKindIsRead`).
   */
  readonly tiebreakerKind: TiebreakerKind | null;
}
