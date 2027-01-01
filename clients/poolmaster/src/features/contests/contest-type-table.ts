import { displayString } from '@poolmaster/contract/display-strings';
import { ContestType, type SportNoun } from '@poolmaster/contract';
import { CalendarCheck, Grid3x3, ListOrdered, Network, ShieldCheck, Shuffle, Star, Wallet, type LucideIcon } from 'lucide-react';
import { bracketRules } from './contest-rules/bracket';
import { budgetPickRules } from './contest-rules/budget-pick';
import { clutchCardRules } from './contest-rules/clutch-card';
import { pickEmRules } from './contest-rules/pick-em';
import { randomDrawRules } from './contest-rules/random-draw';
import type { ContestRulesModule } from './contest-rules/rules-module';
import { squaresRules } from './contest-rules/squares';
import { survivorRules } from './contest-rules/survivor';
import { tieredRules } from './contest-rules/tiered';

/** What the web alone knows of one contest type. */
type ContestTypeRow<Type extends ContestType> = {
  /** The type's icon, wherever a contest type is shown: Create contest, the contest types pages. */
  icon: LucideIcon;
  /** What the type means on its Create contest card, in the sport's words. */
  describe: (participant: SportNoun) => string;
  /** Everything the web does with the type's variant of the API's contest rules. */
  rules: ContestRulesModule<Type>;
};

/**
 * The one table of contest types on the web: a row for each, so a new contest type that has no
 * row does not compile. A row holds only how the web shows a type (its icon and its words) and
 * the pointer to its rules module in `contest-rules/`. It holds no fact about a type: not its
 * board, its entry method, its format, who picks, or any limit. Those are the API's, read from the
 * contest answer or from the contest type definitions, and a screen never works one out from the
 * contest type.
 *
 * Adding a contest type on the web is one row here and one file in `contest-rules/`, and today
 * also what `contest-rules/rules-module.ts` lists: the form's shared values, and the type's
 * picture and How to Play guide, which are keyed by contest type in their own files.
 */
const CONTEST_TYPE_TABLE: { [Type in ContestType]: ContestTypeRow<Type> } = {
  [ContestType.TIERED]: {
    icon: ListOrdered,
    describe: ({ many }) => displayString('page.contests.formatTiered', { participants: many }),
    rules: tieredRules,
  },
  [ContestType.BUDGET_PICK]: {
    icon: Wallet,
    describe: ({ one }) => displayString('page.contests.formatBudget', { participant: one }),
    rules: budgetPickRules,
  },
  [ContestType.RANDOM_DRAW]: {
    icon: Shuffle,
    describe: ({ many }) => displayString('page.contests.formatDraw', { participants: many }),
    rules: randomDrawRules,
  },
  [ContestType.PICK_EM]: {
    icon: CalendarCheck,
    describe: () => displayString('page.contests.formatPickEm'),
    rules: pickEmRules,
  },
  [ContestType.BRACKET]: {
    icon: Network,
    describe: () => displayString('page.contests.formatBracket'),
    rules: bracketRules,
  },
  [ContestType.SURVIVOR]: {
    icon: ShieldCheck,
    describe: () => displayString('page.contests.formatSurvivor'),
    rules: survivorRules,
  },
  [ContestType.SQUARES]: {
    icon: Grid3x3,
    describe: () => displayString('page.contests.formatSquares'),
    rules: squaresRules,
  },
  [ContestType.CLUTCH_CARD]: {
    icon: Star,
    describe: () => displayString('page.contests.formatClutchCard'),
    rules: clutchCardRules,
  },
};

/** Every contest type, in the order a page that lists them all shows them. */
export const CONTEST_TYPES: readonly ContestType[] = Object.values(ContestType);

/** The contest type the Clutch Card page is the page for. */
export const CLUTCH_CARD_PAGE_TYPE = ContestType.CLUTCH_CARD;

/** A contest type's row: how the web shows it, and its rules module. */
export function contestTypeRow<Type extends ContestType>(contestType: Type): ContestTypeRow<Type> {
  return CONTEST_TYPE_TABLE[contestType];
}

/** The rules module of a contest type, or of a rules variant by its own tag. */
export function contestRulesOf<Type extends ContestType>(contestType: Type): ContestRulesModule<Type> {
  return contestTypeRow(contestType).rules;
}
