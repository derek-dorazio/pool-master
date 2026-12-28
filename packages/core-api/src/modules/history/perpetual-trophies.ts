/**
 * Perpetual trophies (#874, #2024, plan §9c): one per contest setup a league runs again Season
 * after Season, with a plate per Season naming its winners. Pure functions over the league's
 * final contests, each already keyed, worked out on read and never stored (Derek 12-02: no trophy
 * table, the contests are the record).
 *
 * A contest arrives with its key: `trophyKeyOf`'s answer (shared domain) for an open year, the one
 * its close saved for a closed one. Nothing here works a key out.
 */

import type { HistoryContest, HistoryContestTrophy } from '@poolmaster/shared/db';
import type { ContestType, TrophyKey } from '@poolmaster/shared/domain';
import { eventNameLabel } from '@poolmaster/shared/display-strings';
import { inSettledOrder } from './settled-order';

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
  contests: HistoryContest[];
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

/** One contest on a trophy, with what its trophy is named from. */
interface TrophyRun {
  contest: HistoryContest;
  trophy: HistoryContestTrophy;
}

/**
 * The league's perpetual trophies, in sports league and name order. A trophy shows from its first
 * Season. A plate's winners are its contests' 1st place squads.
 */
export function buildPerpetualTrophies(contests: readonly HistoryContest[]): PerpetualTrophy[] {
  const byTrophy = new Map<string, { key: TrophyKey; runs: TrophyRun[] }>();
  for (const contest of contests) {
    const { trophy } = contest;
    if (trophy === null) continue;
    // A map key only, never read back or sent: the typed ids side by side.
    const mapKey = JSON.stringify([trophy.key.templateId, trophy.key.slotDefinitionIds]);
    byTrophy.set(mapKey, { key: trophy.key, runs: [...(byTrophy.get(mapKey)?.runs ?? []), { contest, trophy }] });
  }

  return [...byTrophy.values()]
    .map(({ key, runs }): PerpetualTrophy => {
      const newestFirst = [...runs].sort((left, right) => right.contest.season.championshipYear - left.contest.season.championshipYear
        || (right.contest.completedAt?.getTime() ?? 0) - (left.contest.completedAt?.getTime() ?? 0)
        || inSettledOrder(right.contest, left.contest));
      const [newest] = newestFirst as [TrophyRun, ...TrophyRun[]];
      const plates = new Map<string, PerpetualPlate>();
      for (const { contest } of newestFirst) {
        const plate = plates.get(contest.season.id) ?? {
          seasonId: contest.season.id,
          seasonName: contest.season.name,
          year: contest.season.championshipYear,
          previousSeasonId: contest.previousSeasonId,
          contests: [],
          winnerSquadIds: [],
        };
        plates.set(contest.season.id, {
          ...plate,
          contests: [...plate.contests, contest],
          winnerSquadIds: [...new Set([...plate.winnerSquadIds, ...contest.finishes.filter((finish) => finish.place === 1).map((finish) => finish.squadId)])],
        });
      }
      return {
        ...key,
        name: `${trophySubject(newest)} ${newest.trophy.setupName}`,
        templateName: newest.trophy.setupName,
        sportLeagueId: newest.contest.sportLeagueId,
        sportLeagueName: newest.contest.sportLeagueName,
        contestType: newest.contest.contestType,
        plates: [...plates.values()],
      };
    })
    .sort((left, right) => left.sportLeagueName.localeCompare(right.sportLeagueName) || left.name.localeCompare(right.name));
}

/**
 * What a trophy is run on, from its newest run: a single slot's proper name ("Masters"), else its
 * one event's name ("NFL Playoffs"), else its sports league ("NFL") for a season-long pool.
 */
function trophySubject({ contest, trophy }: TrophyRun): string {
  return trophy.soleSlotName ?? (trophy.event === null ? null : eventNameLabel(trophy.event)) ?? contest.sportLeagueName;
}
