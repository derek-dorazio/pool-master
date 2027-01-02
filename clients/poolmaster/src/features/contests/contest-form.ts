import { zCreateContestRequest, zMaxEntriesPerSquad } from '@poolmaster/contract/sdk/schemas';
import type { ContestGamesWords } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestConfigTemplateDto, ContestScoringDto, CreateContestRequest } from '@/lib/api';
import { contestFormPart, joinFormParts, type ContestFormPart } from './contest-form-part';
import { tieredRosterSizeFor } from './contest-rules/by-tier-rules';
import type { ContestRulesDraft, ContestRulesFacts } from './contest-rules/rules-module';
import { contestScoringPart, type ScoringFacts, type ScoringSaid } from './contest-scoring-settings';
import { contestRulesOf } from './contest-type-table';
import { membersWillSeeRules } from './members-will-see';

/** What the API says of a contest, or of the preset a new one starts from, that its form is made from. */
export type ContestSetup = {
  /** The rules and scoring it starts from. */
  configuration: ContestConfigTemplateDto['configuration'];
  /** The entry limit the contest type fixes (#2629), or null while the commissioner sets it. */
  fixedEntryLimit: number | null;
  /** Whether a bye counts as a win (#2170). */
  byeCountsAsWin: boolean;
  /** What the games it covers are like (#4623). */
  games: ContestGamesWords;
  rules: ContestRulesFacts;
  scoring: ScoringFacts;
};

/** A contest's rules and scoring as its form holds them. */
export type ContestTyped = {
  /** The rules alone, as the preview draws them. */
  rules: ContestRulesDraft;
  /** The rules, with the scoring settings where the definition takes any: what the request sends. */
  configuration: NonNullable<CreateContestRequest['configuration']>;
  /** The scoring the contest will have. */
  scoring: ContestScoringDto;
  /** The sentence members read about them. */
  sentence: string;
};

/** Entries per member, which every contest type shares. Empty is no limit (#2626); a limit the contest type fixes has no field and is sent as the API gave it. */
function entryLimitPart(start: number | null, fixedEntryLimit: number | null): ContestFormPart<{ maxEntriesPerSquad: number | null }> {
  if (fixedEntryLimit !== null) {
    return contestFormPart({ shape: {}, values: {}, fields: () => [], said: () => ({ maxEntriesPerSquad: fixedEntryLimit }) });
  }
  return contestFormPart({
    shape: { maxEntriesPerSquad: zMaxEntriesPerSquad },
    values: { maxEntriesPerSquad: start ?? '' },
    fields: (field) => [field.number('maxEntriesPerSquad', { label: displayString('page.contests.rulesEntriesPerMember'), helperText: displayString('page.contests.rulesBlankNoLimit') })],
    said: (checked) => checked,
  });
}

/**
 * The rules and scoring of one contest as one part of a form: its contest type's rules, the entry
 * limit, then the scoring settings its definition takes. Create and Edit contest both draw it.
 */
export function contestSetupPart({ byeCountsAsWin, configuration: start, fixedEntryLimit, games, rules: facts, scoring: scoringFacts }: ContestSetup): ContestFormPart<ContestTyped> {
  const rulesAndLimit = joinFormParts(contestRulesOf(start.contestType).part(start, facts), entryLimitPart(start.maxEntriesPerSquad, fixedEntryLimit));
  const scoringPart = contestScoringPart(start.scoring, scoringFacts);
  const typedOf = (rules: ContestRulesDraft, settings: ScoringSaid): ContestTyped => ({
    rules,
    configuration: settings.scoring === null ? rules : { ...rules, scoring: settings.scoring },
    scoring: settings.draft,
    sentence: membersWillSeeRules(rules, settings, {
      participant: facts.participant,
      salaryCap: facts.salaryCap,
      // The roster the typed picks per tier make, as the API's choices for the event say.
      tiers: { tierCount: facts.tierCount, rosterSize: 'picksPerTier' in rules ? tieredRosterSizeFor(rules.picksPerTier, facts.tieredRosterChoices) : null },
      games,
      byeCountsAsWin,
    }),
  });
  return {
    shape: { ...rulesAndLimit.shape, ...scoringPart.shape },
    values: { ...rulesAndLimit.values, ...scoringPart.values },
    fields: (field) => [...rulesAndLimit.fields(field), ...scoringPart.fields(field)],
    said: (checked) => typedOf(rulesAndLimit.said(checked), scoringPart.said(checked)),
    read: (held) => {
      const [rules, settings] = [rulesAndLimit.read(held), scoringPart.read(held)];
      return rules === null || settings === null ? null : typedOf(rules, settings);
    },
  };
}

/**
 * The contest's name, as its create request checks it. The line under it is the sentence members
 * will read beside the name, while the rules typed make one.
 */
export function contestNamePart(name: string, setup: ContestFormPart<ContestTyped>) {
  return contestFormPart({
    shape: { name: zCreateContestRequest.shape.name },
    values: { name },
    fields: (field) => [field.text('name', { label: displayString('page.contests.createNameLabel'), helperText: (held) => membersLine(setup.read(held)) })],
    said: (checked) => checked,
  });
}

/** The line under the contest's name: the sentence members will read beside it, while the rules typed make one. */
function membersLine(typed: ContestTyped | null): string | undefined {
  return typed === null ? undefined : displayString('page.contests.previewMembersWillSee', { rules: typed.sentence });
}
