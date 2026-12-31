/**
 * The league's record book (#873, plan §11): pure functions over its final contests' finishes and
 * its championship years and perpetual trophies, so the records are worked out on read and never stored. Each record is
 * ranked from candidates (one per squad, or one per squad and year, or one per win) to its holders,
 * every one on a tie, and the next best value's holders.
 */

import type { HistoryContest } from '@poolmaster/shared/db';
import { podiumPlaceFor, RecordType, isHallOfLameRecord } from '@poolmaster/shared/domain';
import { type PerpetualPlate, type PerpetualTrophy, plateWinnersOf } from './perpetual-trophies';
import { inSettledOrder } from './settled-order';

/** A squad's finish in a contest, with the contest. */
interface ContestFinish {
  squadId: string;
  place: number;
  contest: HistoryContest;
}

/** One way a squad could hold a record: its value, and the year or contest it was set in. */
export interface RecordCandidate {
  squadId: string;
  value: number;
  year: number | null;
  contest: HistoryContest | null;
}

/** The holders of one value of a record. */
export interface RecordStand {
  value: number;
  holders: RecordCandidate[];
}

export interface RankedRecord {
  type: RecordType;
  best: RecordStand;
  nextBest: RecordStand | null;
}

/** A championship year and its champions (its 1st, several on a tie), for the years that are over. */
export interface ChampionshipYearChampions {
  year: number;
  championSquadIds: string[];
}

/** A last place needs at least this many squads in the contest, so a two-squad contest's 2nd is not "last". */
export const LAST_PLACE_MIN_SQUADS = 3;

/**
 * Every record somebody holds, in `RecordType` order; the Hall of Lame's only when the league shows
 * it. A record nobody holds yet (no win, no championship) is left out. Every finish counts (#2023).
 */
export function rankRecords(
  contests: readonly HistoryContest[],
  championships: readonly ChampionshipYearChampions[],
  trophies: readonly PerpetualTrophy<HistoryContest>[],
  { hallOfLame }: { hallOfLame: boolean },
): RankedRecord[] {
  const settled = [...contests].sort(inSettledOrder);
  const counted = settled.flatMap((contest) => contest.finishes.map(({ squadId, place }): ContestFinish => ({ squadId, place, contest })));
  const wins = counted.filter((finish) => finish.place === 1);
  const candidates: Record<RecordType, RecordCandidate[]> = {
    [RecordType.MOST_CHAMPIONSHIPS]: countBySquad(championships.flatMap((year) => year.championSquadIds)),
    [RecordType.BACK_TO_BACK_CHAMPIONS]: championshipRuns(championships).filter((candidate) => candidate.value >= 2),
    [RecordType.MOST_WINS_IN_A_YEAR]: winsByYear(wins),
    [RecordType.MOST_WINS_ALL_TIME]: countBySquad(wins.map((finish) => finish.squadId)),
    [RecordType.LONGEST_PODIUM_RUN]: podiumRuns(counted),
    [RecordType.BIGGEST_FIELD_WON]: wins.map((finish) => ({ squadId: finish.squadId, value: finish.contest.rankedEntryCount, year: finish.contest.season.championshipYear, contest: finish.contest })),
    [RecordType.REPEAT_WINNER]: trophies.flatMap(repeatWins).filter((candidate) => candidate.value >= 2),
    [RecordType.MOST_RUNNER_UPS]: countBySquad(counted.filter((finish) => finish.place === 2).map((finish) => finish.squadId)),
    [RecordType.MOST_FOURTHS]: countBySquad(counted.filter((finish) => finish.place === 4).map((finish) => finish.squadId)),
    [RecordType.MOST_LAST_PLACES]: countBySquad(settled.flatMap(lastPlaces).map((finish) => finish.squadId)),
    [RecordType.LONGEST_DROUGHT]: droughts(counted),
  };
  return Object.values(RecordType).filter((type) => hallOfLame || !isHallOfLameRecord(type)).flatMap((type) => {
    const ranked = rank(candidates[type]);
    return ranked === null ? [] : [{ type, ...ranked }];
  });
}

/** The best value's candidates and the next best's; null when nobody has one above 0. */
function rank(candidates: readonly RecordCandidate[]): { best: RecordStand; nextBest: RecordStand | null } | null {
  const values = [...new Set(candidates.map((candidate) => candidate.value).filter((value) => value > 0))].sort((left, right) => right - left);
  const stand = (value: number | undefined): RecordStand | null => value === undefined ? null : {
    value,
    holders: candidates.filter((candidate) => candidate.value === value),
  };
  const best = stand(values.at(0));
  return best === null ? null : { best, nextBest: stand(values.at(1)) };
}

function countBySquad(squadIds: readonly string[]): RecordCandidate[] {
  const counts = new Map<string, number>();
  for (const squadId of squadIds) counts.set(squadId, (counts.get(squadId) ?? 0) + 1);
  return [...counts].map(([squadId, value]) => ({ squadId, value, year: null, contest: null }));
}

/** Each squad's wins in each year it won. */
function winsByYear(wins: readonly ContestFinish[]): RecordCandidate[] {
  const counts = new Map<string, RecordCandidate>();
  for (const finish of wins) {
    const key = `${finish.squadId}:${String(finish.contest.season.championshipYear)}`;
    const known = counts.get(key);
    counts.set(key, { squadId: finish.squadId, value: (known?.value ?? 0) + 1, year: finish.contest.season.championshipYear, contest: null });
  }
  return [...counts.values()];
}

/** Each squad's longest run of championships in consecutive years, ending in its year (the latest on a tie). */
function championshipRuns(championships: readonly ChampionshipYearChampions[]): RecordCandidate[] {
  const yearsBySquad = new Map<string, number[]>();
  for (const { year, championSquadIds } of championships) {
    for (const squadId of championSquadIds) yearsBySquad.set(squadId, [...(yearsBySquad.get(squadId) ?? []), year]);
  }
  return [...yearsBySquad].map(([squadId, years]) => longestRun(squadId, [...years].sort((left, right) => left - right).map((year, index, sorted) => ({
    year,
    continues: index > 0 && sorted[index - 1] === year - 1,
  }))));
}

/** The squads in 1st place of a contest. */
function firstPlacesOf(contest: HistoryContest): string[] {
  return contest.finishes.filter((finish) => finish.place === 1).map((finish) => finish.squadId);
}

/**
 * Whether the plate's Season comes straight after one the squad won too. Every contest of a plate is
 * in one Season, and says the Season before it in its sports league's order, never a year minus one.
 */
function followsAWin(plate: PerpetualPlate<HistoryContest>, won: ReadonlyMap<string, unknown>): boolean {
  const previousSeasonId = plate.contests.at(0)?.previousSeasonId;
  return previousSeasonId != null && won.has(previousSeasonId);
}

/**
 * Each squad's longest run of a perpetual trophy won in consecutive Seasons (#2024), one per trophy
 * it won, ending in its Season (the latest on a tie) and naming that Season's contest completed
 * last. Seasons follow their sport league's order, so a Season that was never held (no row) is no
 * gap, while one the league did not run the contest in breaks the run.
 */
function repeatWins(trophy: PerpetualTrophy<HistoryContest>): RecordCandidate[] {
  const wonBySquad = new Map<string, Map<string, PerpetualPlate<HistoryContest>>>();
  for (const plate of trophy.plates) {
    for (const squadId of plateWinnersOf(plate, firstPlacesOf)) {
      wonBySquad.set(squadId, (wonBySquad.get(squadId) ?? new Map<string, PerpetualPlate<HistoryContest>>()).set(plate.seasonId, plate));
    }
  }
  return [...wonBySquad].map(([squadId, won]) => {
    const plates = [...won.values()].sort((left, right) => left.year - right.year);
    const run = longestRun(squadId, plates.map((plate) => ({ year: plate.year, continues: followsAWin(plate, won) })));
    // The plate's contests run the one completed last first.
    return { ...run, contest: plates.find((plate) => plate.year === run.year)?.contests.at(0) ?? null };
  });
}

/** Each squad's longest run of contests on the podium, of those it placed in, ending in its year. */
function podiumRuns(counted: readonly ContestFinish[]): RecordCandidate[] {
  const bySquad = new Map<string, ContestFinish[]>();
  for (const finish of counted) bySquad.set(finish.squadId, [...(bySquad.get(finish.squadId) ?? []), finish]);
  return [...bySquad].map(([squadId, rows]) => {
    let run = 0;
    let best: RecordCandidate = { squadId, value: 0, year: null, contest: null };
    for (const finish of rows) {
      run = podiumPlaceFor(finish.place) !== null ? run + 1 : 0;
      if (run > 0 && run >= best.value) best = { squadId, value: run, year: finish.contest.season.championshipYear, contest: null };
    }
    return best;
  });
}

/**
 * The squads last in a contest of three or more squads: the worst place any squad finished in
 * it (each squad's best entry), every squad on it on a tie. A contest everyone won has no last.
 */
function lastPlaces({ finishes }: HistoryContest): HistoryContest['finishes'] {
  const worst = Math.max(...finishes.map((finish) => finish.place));
  return worst > 1 && finishes.length >= LAST_PLACE_MIN_SQUADS
    ? finishes.filter((finish) => finish.place === worst)
    : [];
}

/** Each squad's longest run of contests placed in without a win, ending in its year (the latest on a tie). */
function droughts(counted: readonly ContestFinish[]): RecordCandidate[] {
  const bySquad = new Map<string, ContestFinish[]>();
  for (const finish of counted) bySquad.set(finish.squadId, [...(bySquad.get(finish.squadId) ?? []), finish]);
  return [...bySquad].map(([squadId, rows]) => {
    let run = 0;
    let best: RecordCandidate = { squadId, value: 0, year: null, contest: null };
    for (const finish of rows) {
      run = finish.place === 1 ? 0 : run + 1;
      if (run > 0 && run >= best.value) best = { squadId, value: run, year: finish.contest.season.championshipYear, contest: null };
    }
    return best;
  });
}

/** The longest run of steps that each continue the one before, ending in its year (the latest on a tie). */
function longestRun(squadId: string, steps: ReadonlyArray<{ year: number; continues: boolean }>): RecordCandidate {
  let run = 0;
  let best: RecordCandidate = { squadId, value: 0, year: null, contest: null };
  for (const step of steps) {
    run = step.continues ? run + 1 : 1;
    if (run >= best.value) best = { squadId, value: run, year: step.year, contest: null };
  }
  return best;
}
