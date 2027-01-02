import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestType } from '@poolmaster/contract';

/**
 * How one way to play goes, on the How to Play page: a line on its card, at most two lines on a
 * phone tile (#1701), then three steps, and a note under them where the type needs one.
 */
export interface FormatGuide {
  summary: string;
  steps: readonly [string, string, string];
  /** What happens to a cancelled or moved game and to a missed week (#4623), for a type whose picks are games. */
  note: string | null;
}

/**
 * Each way to play's guide on the How to Play page (#878). A `Record` over the contest types,
 * so a new way to play gains its guide with its definition, as a sport gains its line in its
 * `blurb` sport word.
 */
export const FORMAT_GUIDES: Record<ContestType, FormatGuide> = {
  TIERED: {
    get summary() {
      return displayString('page.contestTypes.guideTieredSummary');
    },
    get steps() {
      return [displayString('page.contestTypes.guideTieredSteps1'), displayString('page.contestTypes.guideTieredSteps2'), displayString('page.contestTypes.guideTieredSteps3')] as const;
    },
    note: null,
  },
  BUDGET_PICK: {
    get summary() {
      return displayString('page.contestTypes.guideBudgetPickSummary');
    },
    get steps() {
      return [displayString('page.contestTypes.guideBudgetPickSteps1'), displayString('page.contestTypes.guideBudgetPickSteps2'), displayString('page.contestTypes.guideBudgetPickSteps3')] as const;
    },
    note: null,
  },
  RANDOM_DRAW: {
    get summary() {
      return displayString('page.contestTypes.guideRandomDrawSummary');
    },
    get steps() {
      return [displayString('page.contestTypes.guideRandomDrawSteps1'), displayString('page.contestTypes.guideRandomDrawSteps2'), displayString('page.contestTypes.guideRandomDrawSteps3')] as const;
    },
    note: null,
  },
  PICK_EM: {
    get summary() {
      return displayString('page.contestTypes.guidePickEmSummary');
    },
    get steps() {
      return [displayString('page.contestTypes.guidePickEmSteps1'), displayString('page.contestTypes.guidePickEmSteps2'), displayString('page.contestTypes.guidePickEmSteps3')] as const;
    },
    get note() {
      return displayString('page.contestTypes.guidePickEmNote');
    },
  },
  BRACKET: {
    get summary() {
      return displayString('page.contestTypes.guideBracketSummary');
    },
    get steps() {
      return [displayString('page.contestTypes.guideBracketSteps1'), displayString('page.contestTypes.guideBracketSteps2'), displayString('page.contestTypes.guideBracketSteps3')] as const;
    },
    get note() {
      return displayString('page.contestTypes.guideBracketNote');
    },
  },
  SURVIVOR: {
    get summary() {
      return displayString('page.contestTypes.guideSurvivorSummary');
    },
    get steps() {
      return [displayString('page.contestTypes.guideSurvivorSteps1'), displayString('page.contestTypes.guideSurvivorSteps2'), displayString('page.contestTypes.guideSurvivorSteps3')] as const;
    },
    get note() {
      return displayString('page.contestTypes.guideSurvivorNote');
    },
  },
  SQUARES: {
    get summary() {
      return displayString('page.contestTypes.guideSquaresSummary');
    },
    get steps() {
      return [displayString('page.contestTypes.guideSquaresSteps1'), displayString('page.contestTypes.guideSquaresSteps2'), displayString('page.contestTypes.guideSquaresSteps3')] as const;
    },
    note: null,
  },
  CLUTCH_CARD: {
    get summary() {
      return displayString('page.contestTypes.guideClutchCardSummary');
    },
    get steps() {
      return [displayString('page.contestTypes.guideClutchCardSteps1'), displayString('page.contestTypes.guideClutchCardSteps2'), displayString('page.contestTypes.guideClutchCardSteps3')] as const;
    },
    note: null,
  },
};
