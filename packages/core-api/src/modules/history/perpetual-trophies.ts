/**
 * Perpetual trophies (#874, #2024, plan §9c): one per contest setup a league runs again Season
 * after Season, with a plate per Season naming its winners. Pure functions over the league's
 * final contests, each already keyed, worked out on read and never stored (Derek 12-02: no trophy
 * table, the contests are the record).
 *
 * A contest arrives with its key: `trophyKeyOf`'s answer (shared domain) for an open year, the one
 * its close saved for a closed one. Nothing here works a key out.
 */

import type { HistoryContest, HistoryContestTrophy, SquadTrophyRun, TrophyRun } from '@poolmaster/shared/db';
import type { ContestType, TrophyKey } from '@poolmaster/shared/domain';
import { eventNameLabel } from '@poolmaster/shared/display-strings';
import { inSettledOrder } from './settled-order';

/** A contest a trophy can be built from, whatever it says of who placed in it. */
type RunContest = Omit<TrophyRun, 'trophy' | 'winnerSquadIds'> & { trophy: HistoryContestTrophy | null };

export interface PerpetualPlate<Contest extends RunContest> {
  seasonId: string;
  /** The Season's name, such as "2025-26". */
  seasonName: string;
  /** The Season's championship year, which orders the plates. */
  year: number;
  /** The Season's contests on the trophy, the one completed last first. */
  contests: Contest[];
}

export interface PerpetualTrophy<Contest extends RunContest> {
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
  plates: PerpetualPlate<Contest>[];
}

/** One contest on a trophy, with what its trophy is named from. */
interface KeyedContest<Contest extends RunContest> {
  contest: Contest;
  trophy: HistoryContestTrophy;
}

/**
 * The league's perpetual trophies, in sports league and name order. A trophy shows from its first
 * Season.
 */
export function buildPerpetualTrophies<Contest extends RunContest>(contests: readonly Contest[]): PerpetualTrophy<Contest>[] {
  const byTrophy = new Map<string, { key: TrophyKey; runs: KeyedContest<Contest>[] }>();
  for (const contest of contests) {
    const { trophy } = contest;
    if (trophy === null) continue;
    // A map key only, never read back or sent: the typed ids side by side.
    const mapKey = JSON.stringify([trophy.key.templateId, trophy.key.slotDefinitionIds]);
    byTrophy.set(mapKey, { key: trophy.key, runs: [...(byTrophy.get(mapKey)?.runs ?? []), { contest, trophy }] });
  }

  return [...byTrophy.values()]
    .map(({ key, runs }): PerpetualTrophy<Contest> => {
      const newestFirst = [...runs].sort((left, right) => right.contest.season.championshipYear - left.contest.season.championshipYear
        || (right.contest.completedAt?.getTime() ?? 0) - (left.contest.completedAt?.getTime() ?? 0)
        || inSettledOrder(right.contest, left.contest));
      const [newest] = newestFirst as [KeyedContest<Contest>, ...KeyedContest<Contest>[]];
      const plates = new Map<string, PerpetualPlate<Contest>>();
      for (const { contest } of newestFirst) {
        const plate = plates.get(contest.season.id) ?? {
          seasonId: contest.season.id,
          seasonName: contest.season.name,
          year: contest.season.championshipYear,
          contests: [],
        };
        plates.set(contest.season.id, { ...plate, contests: [...plate.contests, contest] });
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
 * One squad's trophy runs out of the record book's contests, which hold every squad's finish: the
 * same rows `TrophyContests.readSquadTrophyRuns` and `ClosedYearReader.findSquadTrophyRuns` read
 * for a page without the record book.
 */
export function squadTrophyRunsOf(contests: readonly HistoryContest[], squadId: string): SquadTrophyRun[] {
  return contests.flatMap(({ previousSeasonId: _previousSeasonId, finishes, trophy, ...run }): SquadTrophyRun[] => {
    if (trophy === null) return [];
    const own = finishes.find((finish) => finish.squadId === squadId);
    return [{
      ...run,
      trophy,
      winnerSquadIds: finishes.filter((finish) => finish.place === 1).map((finish) => finish.squadId),
      squadFinish: own === undefined ? null : { place: own.place, tiedCount: own.tiedCount },
    }];
  });
}

/** Every squad that won one of the plate's contests, each once, as `winnersOf` reads a contest's 1st places; none when nobody placed. */
export function plateWinnersOf<Contest extends RunContest>(plate: PerpetualPlate<Contest>, winnersOf: (contest: Contest) => readonly string[]): string[] {
  return [...new Set(plate.contests.flatMap(winnersOf))];
}

/**
 * What a trophy is run on, from its newest run: a single slot's proper name ("Masters"), else its
 * one event's name ("NFL Playoffs"), else its sports league ("NFL") for a season-long pool.
 */
function trophySubject({ contest, trophy }: KeyedContest<RunContest>): string {
  return trophy.soleSlotName ?? (trophy.event === null ? null : eventNameLabel(trophy.event)) ?? contest.sportLeagueName;
}
