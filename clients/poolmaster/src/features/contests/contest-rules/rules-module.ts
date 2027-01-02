import { displayString } from '@poolmaster/contract/display-strings';
import { type ContestRulesWords, type ContestType, type SportNoun } from '@poolmaster/contract';
import type {
  ContestConfigTemplateDto,
  ContestRulesLimitsDto,
  ContestScoringDto,
  GamePickPreviewRequest,
  RosterPickPreviewRequest,
  TieredRosterChoiceDto,
} from '@/lib/api';
import type { ContestFormPart } from '../contest-form-part';

/**
 * What every contest rules module is made of, and what the modules share. The API's contest rules
 * are a union with one variant per contest type, and `contestType` is its tag. Everything the web
 * does with one variant (its part of the form, its pick preview, its words) is in that variant's
 * own file in this folder, and `contest-type-table.ts` points at it. The contest form, the pick
 * preview and the members sentence ask the table. No other web file names a contest type:
 * `no-restricted-imports` holds it (rules/react-ui-rules.md §5).
 *
 * Adding a contest type is one file here and one row in the table, and today also, outside the
 * table, its picture (`FORMAT_SCENES`) and its How to Play guide (`FORMAT_GUIDES`). The compiler
 * asks for each. A module adds no limit, default or option list of its own: a field's range is
 * its request schema's, narrowed by what the template or event read allows, and it starts from the
 * preset's or the contest's saved rules.
 */

/** "Golfers per entry", "Horses per entry": the roster-size field's label, in the sport's words. */
export function perEntryLabel(participant: SportNoun) {
  return displayString('page.contests.rulesPerEntry', { participants: `${participant.many.charAt(0).toUpperCase()}${participant.many.slice(1)}` });
}

/** "Best 4 of 6": the line under "Scores that count" as the two numbers are typed. */
export function bestOf(counted: number | string, total: number | string) {
  return displayString('page.contests.rulesBestOf', { counted: counted === '' ? '?' : counted, total: total === '' ? '?' : total });
}

/** What the API says of the contest's event and setup that the rules are typed against. */
export type ContestRulesFacts = {
  /** The template's or the contest's bounds on the rules (#2107). */
  limits: ContestRulesLimitsDto;
  /** What the event's sport calls a competitor: "golfer", "horse". */
  participant: SportNoun;
  /** The event's salary cap, or null while its field is unpriced. */
  salaryCap: number | null;
  /** How many tiers an entry picks from; 0 while there are none. */
  tierCount: number;
  /** The event's picks-per-tier choices, empty until its tiers are filled. */
  tieredRosterChoices: readonly TieredRosterChoiceDto[];
};

/**
 * The rules, every value set (#3162): the shape the API answers a template's and a contest's rules
 * in, without the scoring it carries (#3379), which the scoring part says.
 */
export type ContestRulesDraft = ContestConfigTemplateDto['configuration'] extends infer Each
  ? Each extends unknown ? Omit<Each, 'scoring'> : never
  : never;

/** One variant of the rules, by its tag. */
export type RulesDraftOf<Type extends ContestType> = Extract<ContestRulesDraft, { contestType: Type }>;

/** One variant's own rules: all but the entry limit, which every variant shares. */
type OwnRulesOf<Type extends ContestType> = RulesDraftOf<Type> extends infer Each
  ? Each extends unknown ? Omit<Each, 'maxEntriesPerSquad'> : never
  : never;

/** The setup's rules as a pick preview reads them: a roster setup's, or a game setup's. */
export type PreviewRules =
  | { kind: 'roster'; rules: RosterPickPreviewRequest['rules'] }
  | { kind: 'games'; rules: GamePickPreviewRequest['rules']; pickBasis: GamePickPreviewRequest['pickBasis'] };

/**
 * Everything the web does with one variant of the contest rules. The table gives the module for a
 * contest type; nothing but the table reads a module by name, except a screen that exists for
 * one contest type only.
 */
export type ContestRulesModule<Type extends ContestType> = {
  /** The variant's own fields, started from the preset's or the contest's rules. */
  part: (start: RulesDraftOf<Type>, facts: ContestRulesFacts) => ContestFormPart<OwnRulesOf<Type>>;
  /**
   * The rules as the pick preview's request takes them, or null for a variant with no pick screen
   * to preview. `pickBasis` is the setup's, where its scoring has one.
   */
  preview: (configuration: RulesDraftOf<Type>, pickBasis: GamePickPreviewRequest['pickBasis']) => PreviewRules | null;
  /** The rules as the rules sentence words them, with the scoring the contest will have where the sentence names it. */
  words: (configuration: RulesDraftOf<Type>, scoring: ContestScoringDto) => ContestRulesWords;
};
