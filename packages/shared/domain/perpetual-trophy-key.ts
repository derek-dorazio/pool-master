/**
 * The recurring-contest key (#874, #2024, #3971): what makes two contests of a league runs of the
 * same perpetual trophy. One computation, called by History for an open year's contests and by the
 * year close, which saves its answer on the closed year's contest rows so a closed year never
 * decides it again.
 *
 * The key is typed ids, never a built string: a ONE_SLOT contest's trophy is its template and the
 * slot definitions it covers (the Masters tiered and the Memorial tiered are two trophies); an
 * ALL_LISTED or FROM_SLOT contest's is its template alone (a playoff bracket, a season-long pool).
 * A contest whose type ranks no entries (squares) has none: it names no winner in History (Derek 12-03, #2022).
 */

import { TemplateCoverageMode } from '@poolmaster/contract';
import type { ContestTypeDefinition } from './contest-type-definition';

/** What a contest's trophy key is read from. */
export interface TrophyKeySource {
  templateId: string;
  coverageMode: TemplateCoverageMode;
  typeDefinition: Pick<ContestTypeDefinition, 'ranksEntries'>;
  /** The definitions of the Season slots it covers, each once. */
  slotDefinitions: ReadonlyArray<{ id: string; awardsTrophy: boolean }>;
}

/** A perpetual trophy's identity: its template and, for a ONE_SLOT contest, its slot definitions sorted by id. */
export interface TrophyKey {
  templateId: string;
  slotDefinitionIds: string[];
}

/**
 * The trophy a contest is a run of, or null for none. A ONE_SLOT contest gives one only when every
 * slot it covers awards a trophy (`awardsTrophy`: a tournament or a final, never a week or an early
 * round); a bracket or a season-long pool always does. A contest whose type ranks no entries never does.
 * Don't use for: a contest of a closed championship year; read the key its close saved
 * (`LeagueChampionshipYearContest.trophyTemplateId` and its trophy slots).
 */
export function trophyKeyOf(contest: TrophyKeySource): TrophyKey | null {
  if (!contest.typeDefinition.ranksEntries) return null;
  if (contest.coverageMode !== TemplateCoverageMode.ONE_SLOT) return { templateId: contest.templateId, slotDefinitionIds: [] };
  if (contest.slotDefinitions.length === 0 || !contest.slotDefinitions.every((definition) => definition.awardsTrophy)) return null;
  return { templateId: contest.templateId, slotDefinitionIds: contest.slotDefinitions.map((definition) => definition.id).sort() };
}
