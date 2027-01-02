/**
 * What each ready check of a draft event's release was judged on (#1823), and what a bracket still
 * lacks (#4630): typed facts, which `releaseBlockerWords` words for whoever reads them.
 */
import type { BracketBlockerKind, CompetitionFormat, ReleaseCheckKey } from './enums';
import type { RoundLabelSource } from './display-strings/slot-label';

/** One thing a bracket still lacks, with the facts its words name. */
export type BracketBlocker =
  | { kind: typeof BracketBlockerKind.NOT_LOADED }
  | { kind: typeof BracketBlockerKind.EMPTY_PLACES; count: number }
  | {
      kind: typeof BracketBlockerKind.RESEED_OPEN_PLACES;
      round: RoundLabelSource;
      previousRound: RoundLabelSource;
      /** The seed group's own name; null on a round that has no groups. */
      seedGroupName: string | null;
      openPlaces: number;
      winnersToCome: number;
    }
  | { kind: typeof BracketBlockerKind.RESEED_UNEVEN_GROUP; round: RoundLabelSource; seedGroupName: string | null; teamsToCome: number }
  | { kind: typeof BracketBlockerKind.TEAMS_NOT_PLACED; count: number }
  | { kind: typeof BracketBlockerKind.WITHDRAWN_TEAMS_PLACED; count: number };

/** A ready check's key with the value it was judged on, typed by the key. */
export type ReleaseCheckFacts =
  | { key: typeof ReleaseCheckKey.ROUNDS_SCHEDULED; value: number }
  | { key: typeof ReleaseCheckKey.FIELD_LOADED; value: number }
  | { key: typeof ReleaseCheckKey.TIERS_ASSIGNED; value: number }
  | { key: typeof ReleaseCheckKey.TIERS_FILLED; value: number[] }
  | { key: typeof ReleaseCheckKey.PRICES_ASSIGNED; value: number | null }
  | { key: typeof ReleaseCheckKey.BRACKET_COMPLETE; value: BracketBlocker[] }
  | { key: typeof ReleaseCheckKey.SEATS_FILLED; value: { emptySeats: number; unnamedSeedGroups: string[] } }
  | { key: typeof ReleaseCheckKey.CONTEST_SETUPS_ON; value: number }
  | { key: typeof ReleaseCheckKey.FORMAT_SCORED; value: CompetitionFormat };
