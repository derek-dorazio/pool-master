import { ContestType } from '@poolmaster/shared/domain';

/**
 * Whether the web app has a screen an entry of each contest type makes its picks on. A
 * `Record` over the enum, so a new contest type has to say, and a commissioner cannot create a
 * contest nobody could pick in.
 */
export const HAS_WEB_ENTRY_SCREEN = {
  [ContestType.TIERED]: true,
  [ContestType.BUDGET_PICK]: true,
  [ContestType.RANDOM_DRAW]: true,
  // A pick'em entry picks each week's games on its week screen (#718).
  [ContestType.PICK_EM]: true,
  // A bracket entry fills in its bracket on the contest entry page (#721).
  [ContestType.BRACKET]: true,
  // A survivor entry picks one team a week on the pick'em week screen (#719).
  [ContestType.SURVIVOR]: true,
  // A squares entry claims boxes on the grid (#711).
  [ContestType.SQUARES]: true,
  // A Clutch Card entry picks one player a tier on the tiered entry screen, from its player set (#2054).
  [ContestType.CLUTCH_CARD]: true,
} as const satisfies Record<ContestType, boolean>;

/** The contest types whose entries have a web screen to pick on. */
export type WebEnterableContestType = {
  [Type in ContestType]: (typeof HAS_WEB_ENTRY_SCREEN)[Type] extends true ? Type : never
}[ContestType];

export function hasWebEntryScreen(contestType: ContestType): contestType is WebEnterableContestType {
  return HAS_WEB_ENTRY_SCREEN[contestType];
}
