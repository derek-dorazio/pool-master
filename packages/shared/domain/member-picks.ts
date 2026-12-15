import { ContestType } from '@poolmaster/contract';

/**
 * Whether a contest of each contest type has its members choose their own picks (#2698): a random
 * draw's draw deals each entry its picks, so its members only enter. The one place the rule is
 * kept; the contest read sends it as `membersPick`, and the web words its way in from it ("Make
 * your picks" or "Join the draw").
 */
const MEMBERS_PICK_BY_CONTEST_TYPE = {
  [ContestType.TIERED]: true,
  [ContestType.BUDGET_PICK]: true,
  [ContestType.RANDOM_DRAW]: false,
  [ContestType.PICK_EM]: true,
  [ContestType.BRACKET]: true,
  [ContestType.SURVIVOR]: true,
  [ContestType.SQUARES]: true,
  [ContestType.CLUTCH_CARD]: true,
} as const satisfies Readonly<Record<ContestType, boolean>>;

/** Whether a contest of this type has its members choose their own picks, from `MEMBERS_PICK_BY_CONTEST_TYPE`. */
export function membersPick(contestType: ContestType): boolean {
  return MEMBERS_PICK_BY_CONTEST_TYPE[contestType];
}
