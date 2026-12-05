/**
 * Perpetual trophies (#874, #2024, plan §9c): one per contest setup a league runs again Season
 * after Season, with a plate per Season naming its winners. Pure functions over the league's
 * completed contests and its finishes, worked out on read and never stored (Derek 12-02: no trophy
 * table, the contests are the record).
 *
 * The key is typed ids, never a built string: a ONE_SLOT contest's trophy is its template and the
 * slot definitions it covers (the Masters tiered and the Memorial tiered are two trophies); an
 * ALL_LISTED or FROM_SLOT contest's is its template alone (a playoff bracket, a season-long pool).
 * A squares contest has none: it names no winner in History (Derek 12-03, #2022).
 */

import type { TrophyContest } from '@poolmaster/shared/db';
import { ContestType, TemplateCoverageMode, type SettledContestSquadFinish } from '@poolmaster/shared/domain';
import { eventNameLabel } from '@poolmaster/shared/display-strings';

export interface PerpetualPlate {
  seasonId: string;
  /** The Season's name, such as "2025-26". */
  seasonName: string;
  /** The Season's championship year, which orders the plates. */
  year: number;
  /**
   * The Season before this one in its sports league, by championship year (the model's order, never
   * a year minus one); null for the league's first. A repeat win runs only across adjacent Seasons.
   */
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
  /**
   * What it is run on, then its setup's name, built here ("Masters Tiered: 1 golfer per tier"), so
   * two setups on the same slot never share a name.
   */
  name: string;
  templateName: string;
  /** The sport league it is run in, which a team's history of it is picked by (#1996). */
  sportLeagueId: string;
  sportLeagueName: string;
  contestType: ContestType;
  /** Newest Season first; a Season the league did not run it has no plate. */
  plates: PerpetualPlate[];
}

/**
 * The trophy a contest is a run of, or null for none. A ONE_SLOT contest gives one only when every
 * slot it covers awards a trophy (`awardsTrophy`: a tournament or a final, never a week or an early
 * round); a bracket or a season-long pool always does. A squares contest never does.
 */
export function trophyKeyOf(contest: Pick<TrophyContest, 'templateId' | 'coverageMode' | 'slotDefinitions' | 'contestType'>): { templateId: string; slotDefinitionIds: string[] } | null {
  if (contest.contestType === ContestType.SQUARES) return null;
  if (contest.coverageMode !== TemplateCoverageMode.ONE_SLOT) return { templateId: contest.templateId, slotDefinitionIds: [] };
  if (contest.slotDefinitions.length === 0 || !contest.slotDefinitions.every((definition) => definition.awardsTrophy)) return null;
  return { templateId: contest.templateId, slotDefinitionIds: contest.slotDefinitions.map((definition) => definition.id).sort() };
}

/**
 * The league's perpetual trophies, in sports league and name order. A trophy shows from its first
 * Season. A plate's winners are its contests' 1st place squads.
 */
export function buildPerpetualTrophies(contests: readonly TrophyContest[], finishes: readonly SettledContestSquadFinish[]): PerpetualTrophy[] {
  const winners = new Map<string, string[]>();
  for (const finish of finishes) {
    if (finish.place === 1) winners.set(finish.contestId, [...(winners.get(finish.contestId) ?? []), finish.squadId]);
  }
  const winnersOf = (contest: TrophyContest): string[] => winners.get(contest.id) ?? [];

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
        name: `${trophySubject(newest)} ${newest.templateName}`,
        templateName: newest.templateName,
        sportLeagueId: newest.sportLeagueId,
        sportLeagueName: newest.sportLeagueName,
        contestType: newest.contestType,
        plates: [...plates.values()],
      };
    })
    .sort((left, right) => left.sportLeagueName.localeCompare(right.sportLeagueName) || left.name.localeCompare(right.name));
}

/**
 * What a trophy is run on, from its newest run: a single slot's proper name ("Masters"), else its
 * one event's name ("NFL Playoffs"), else its sports league ("NFL") for a season-long pool.
 */
function trophySubject(newest: TrophyContest): string {
  const slotName = newest.slotDefinitions.length === 1 ? newest.slotDefinitions.at(0)?.name ?? null : null;
  return slotName ?? (newest.event === null ? null : eventNameLabel(newest.event)) ?? newest.sportLeagueName;
}
