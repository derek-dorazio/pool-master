import { ContestType } from '@poolmaster/contract';

/**
 * Whether a contest of each contest type picks players (#2025, #2026): a Clutch Card picks players
 * of the teams still playing. A league with an active template of such a type builds player field
 * rows and reads box scores for the slots such a contest covers. The one place the rule is kept.
 */
const PICKS_PLAYERS_BY_CONTEST_TYPE = {
  [ContestType.TIERED]: false,
  [ContestType.BUDGET_PICK]: false,
  [ContestType.RANDOM_DRAW]: false,
  [ContestType.PICK_EM]: false,
  [ContestType.BRACKET]: false,
  [ContestType.SURVIVOR]: false,
  [ContestType.SQUARES]: false,
  [ContestType.CLUTCH_CARD]: true,
} as const satisfies Readonly<Record<ContestType, boolean>>;

/**
 * Whether a contest of this type picks players, from `PICKS_PLAYERS_BY_CONTEST_TYPE`. The contest read
 * sends it as `picksPlayers`, and the web words a pick from it ("player", or the sport's own word).
 */
export function picksPlayers(contestType: ContestType): boolean {
  return PICKS_PLAYERS_BY_CONTEST_TYPE[contestType];
}

/** The contest types whose contests pick players, from `PICKS_PLAYERS_BY_CONTEST_TYPE`. */
export const PLAYER_PICK_CONTEST_TYPES: readonly ContestType[] = Object.values(ContestType)
  .filter(picksPlayers);
