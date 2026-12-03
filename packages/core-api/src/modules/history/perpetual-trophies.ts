/**
 * Perpetual trophies (#874, #2024, plan §9c): one per contest setup a league runs again Season
 * after Season, with a plate per Season naming its winners. Pure functions over the league's
 * completed contests and its finishes, worked out on read and never stored (Derek 12-02: no trophy
 * table, the contests are the record).
 *
 * The key is typed ids, never a built string: a ONE_SLOT contest's trophy is its template and the
 * slot definitions it covers (the Masters tiered and the Memorial tiered are two trophies); an
 * ALL_LISTED or FROM_SLOT contest's is its template alone (a playoff bracket, a season-long pool).
 */

import type { TrophyContest } from '@poolmaster/shared/db';
import { ContestType, TemplateCoverageMode, formatContestTypeName, type SettledContestSquadFinish } from '@poolmaster/shared/domain';

export interface PerpetualPlate {
  seasonId: string;
  /** The Season's name, such as "2025-26". */
  seasonName: string;
  /** The Season's championship year, which orders the plates. */
  year: number;
  /** The Season before this one in its sport league's order; null for its first. */
  previousSeasonId: string | null;
  /** The Season's contests on the trophy, the one completed last first. */
  contestIds: string[];
  /** Every squad that won one of them, each once; none when nobody placed. */
  winnerSquadIds: string[];
}

export interface PerpetualTrophy {
  templateId: string;
  /** A ONE_SLOT trophy's slot definitions, sorted by id; empty for a trophy keyed by its template alone. */
  slotDefinitionIds: string[];
  /** What it is run on with the way of picking, built here: "Masters Tiered", "NFL Playoffs Bracket". */
  name: string;
  templateName: string;
  sportLeagueName: string;
  contestType: ContestType;
  /** Newest Season first; a Season the league did not run it has no plate. */
  plates: PerpetualPlate[];
}

/**
 * The trophy a contest is a run of, or null for none. A ONE_SLOT contest gives one only when every
 * slot it covers awards a trophy (`awardsTrophy`: a tournament or a final, never a week or an early
 * round); a bracket or a season-long pool always does.
 */
export function trophyKeyOf(contest: Pick<TrophyContest, 'templateId' | 'coverageMode' | 'slotDefinitions'>): { templateId: string; slotDefinitionIds: string[] } | null {
  if (contest.coverageMode !== TemplateCoverageMode.ONE_SLOT) return { templateId: contest.templateId, slotDefinitionIds: [] };
  if (contest.slotDefinitions.length === 0 || !contest.slotDefinitions.every((definition) => definition.awardsTrophy)) return null;
  return { templateId: contest.templateId, slotDefinitionIds: contest.slotDefinitions.map((definition) => definition.id).sort() };
}

/**
 * The league's perpetual trophies, in sports league, name and contest type order. A trophy shows
 * from its first Season. A plate's winners are its contests' 1st place squads, or for a squares
 * contest (which writes no finishes, #2022) the squad holding the final-score box.
 */
export function buildPerpetualTrophies(contests: readonly TrophyContest[], finishes: readonly SettledContestSquadFinish[]): PerpetualTrophy[] {
  const winners = new Map<string, string[]>();
  for (const finish of finishes) {
    if (finish.place === 1) winners.set(finish.contestId, [...(winners.get(finish.contestId) ?? []), finish.squadId]);
  }
  const winnersOf = (contest: TrophyContest): string[] => contest.contestType === ContestType.SQUARES
    ? (contest.finalBoxSquadId === null ? [] : [contest.finalBoxSquadId])
    : winners.get(contest.id) ?? [];

  const byTrophy = new Map<string, { key: NonNullable<ReturnType<typeof trophyKeyOf>>; runs: TrophyContest[] }>();
  for (const contest of contests) {
    const key = trophyKeyOf(contest);
    if (key === null) continue;
    // A map key only, never read back or sent: the typed ids side by side.
    const mapKey = JSON.stringify([key.templateId, key.slotDefinitionIds]);
    byTrophy.set(mapKey, { key, runs: [...(byTrophy.get(mapKey)?.runs ?? []), contest] });
  }

  return [...byTrophy.values()]
    .map(({ key, runs }): PerpetualTrophy => {
      const newestFirst = [...runs].sort((left, right) => right.season.championshipYear - left.season.championshipYear
        || (right.completedAt?.getTime() ?? 0) - (left.completedAt?.getTime() ?? 0));
      const [newest] = newestFirst as [TrophyContest, ...TrophyContest[]];
      const plates = new Map<string, PerpetualPlate>();
      for (const contest of newestFirst) {
        const plate = plates.get(contest.season.id) ?? {
          seasonId: contest.season.id,
          seasonName: contest.season.name,
          year: contest.season.championshipYear,
          previousSeasonId: contest.previousSeasonId,
          contestIds: [],
          winnerSquadIds: [],
        };
        plates.set(contest.season.id, {
          ...plate,
          contestIds: [...plate.contestIds, contest.id],
          winnerSquadIds: [...new Set([...plate.winnerSquadIds, ...winnersOf(contest)])],
        });
      }
      return {
        ...key,
        name: `${trophySubject(newest)} ${formatContestTypeName(newest.contestType)}`,
        templateName: newest.templateName,
        sportLeagueName: newest.sportLeagueName,
        contestType: newest.contestType,
        plates: [...plates.values()],
      };
    })
    .sort((left, right) => left.sportLeagueName.localeCompare(right.sportLeagueName)
      || left.name.localeCompare(right.name)
      || left.templateName.localeCompare(right.templateName));
}

/**
 * What a trophy is run on, from its newest run: a single slot's proper name ("Masters"), else its
 * one event's name ("NFL Playoffs"), else its sports league ("NFL") for a season-long pool.
 */
function trophySubject(newest: TrophyContest): string {
  const slotName = newest.slotDefinitions.length === 1 ? newest.slotDefinitions.at(0)?.name ?? null : null;
  return slotName ?? newest.eventName ?? newest.sportLeagueName;
}
