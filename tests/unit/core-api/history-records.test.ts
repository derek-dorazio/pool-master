/**
 * The record book (#873): each record ranked from the league's counted contest finishes and its
 * championships of years over, with every holder on a tie and the next best.
 */
import type { HistoryContest } from '@poolmaster/shared/db';
import { RecordType, ContestType, isHallOfLameRecord } from '@poolmaster/shared/domain';
import type { PerpetualTrophy } from '../../../packages/core-api/src/modules/history/perpetual-trophies';
import { rankRecords, type RankedRecord } from '../../../packages/core-api/src/modules/history/records';
import { buildHistoryContest } from '../../support/in-memory-championship';

let settled = 0;

/** A contest and each squad's place in it, settled after every contest made before it, with 10 entries ranked. */
function contest(championshipYear: number, places: Array<[string, number]>, overrides: Partial<HistoryContest> = {}): HistoryContest {
  settled += 1;
  return buildHistoryContest(`contest-${String(settled)}`, championshipYear, places, {
    rankedEntryCount: 10,
    settledAt: new Date(Date.UTC(2025, 0, 1) + settled * 60_000),
    ...overrides,
  });
}

/** A contest one squad placed in. */
const finish = (squadId: string, place: number, championshipYear = 2025) => contest(championshipYear, [[squadId, place]]);

/** The record book alone, the Hall of Lame hidden, as for most tests here. */
function rankBook(contests: HistoryContest[], championships: Parameters<typeof rankRecords>[1]): RankedRecord[] {
  return rankRecords(contests, championships, [], { hallOfLame: false });
}

function record(records: RankedRecord[], type: RecordType): RankedRecord | undefined {
  return records.find((row) => row.type === type);
}

/** A stand as `[value, [squadId, year, contest id][]]`. */
function stand(row: RankedRecord['best'] | null | undefined) {
  return row ? [row.value, row.holders.map((holder) => [holder.squadId, holder.year, holder.contest?.id ?? null])] : null;
}

describe('rankRecords', () => {
  beforeEach(() => {
    settled = 0;
  });

  it('leaves out every record nobody holds yet', () => {
    expect(rankBook([finish('eagles', 2), finish('birdies', 3)], [])).toEqual([
      expect.objectContaining({ type: RecordType.LONGEST_PODIUM_RUN }),
    ]);
    expect(rankBook([], [])).toEqual([]);
  });

  it('counts championships of years over and the longest run of them in consecutive years, two or more, every holder on a tie', () => {
    const records = rankBook([], [
      { year: 2021, championSquadIds: ['eagles'] },
      { year: 2022, championSquadIds: ['eagles', 'birdies'] },
      { year: 2023, championSquadIds: ['birdies'] },
      { year: 2025, championSquadIds: ['eagles'] },
    ]);

    expect(stand(record(records, RecordType.MOST_CHAMPIONSHIPS)?.best)).toEqual([3, [['eagles', null, null]]]);
    expect(stand(record(records, RecordType.MOST_CHAMPIONSHIPS)?.nextBest)).toEqual([2, [['birdies', null, null]]]);
    // Eagles 2021-22 and Birdies 2022-23 are both two in a row; Eagles' 2025 alone is no run.
    expect(stand(record(records, RecordType.BACK_TO_BACK_CHAMPIONS)?.best)).toEqual([2, [['eagles', 2022, null], ['birdies', 2023, null]]]);
    expect(record(records, RecordType.BACK_TO_BACK_CHAMPIONS)?.nextBest).toBeNull();
  });

  it('runs contests settled at the same moment in name order, and two of one name in id order, whatever order they arrive in', () => {
    const settledAt = new Date('2025-04-14T00:00:00.000Z');
    const level = (id: string, name: string, place: number) => buildHistoryContest(id, 2025, [['eagles', place]], { name, settledAt });
    // Alpha 2nd, then the two Bravos, 3rd and 5th, then Zulu 6th: a podium run of two, of one with the Bravos swapped.
    const contests = [level('9', 'Alpha', 2), level('1', 'Bravo', 3), level('2', 'Bravo', 5), level('0', 'Zulu', 6)];

    for (const arrived of [contests, [...contests].reverse()]) {
      expect(stand(record(rankBook(arrived, []), RecordType.LONGEST_PODIUM_RUN)?.best)).toEqual([2, [['eagles', 2025, null]]]);
    }
  });

  it('counts wins in a year and of all time, a shared 1st counting for each', () => {
    const records = rankBook([
      finish('eagles', 1, 2024),
      finish('eagles', 1),
      contest(2025, [['eagles', 1], ['birdies', 1]]),
    ], []);

    expect(stand(record(records, RecordType.MOST_WINS_IN_A_YEAR)?.best)).toEqual([2, [['eagles', 2025, null]]]);
    expect(stand(record(records, RecordType.MOST_WINS_IN_A_YEAR)?.nextBest)).toEqual([1, [['eagles', 2024, null], ['birdies', 2025, null]]]);
    expect(stand(record(records, RecordType.MOST_WINS_ALL_TIME)?.best)).toEqual([3, [['eagles', null, null]]]);
    expect(stand(record(records, RecordType.MOST_WINS_ALL_TIME)?.nextBest)).toEqual([1, [['birdies', null, null]]]);
  });

  it('finds the longest run of contests on the podium in settlement order, ending in the year it ended, a 4th breaking it', () => {
    const records = rankBook([
      finish('eagles', 1, 2024),
      finish('eagles', 3, 2024),
      finish('eagles', 2),
      finish('eagles', 4),
      finish('eagles', 1),
      finish('birdies', 2),
      finish('birdies', 5),
    ], []);

    expect(stand(record(records, RecordType.LONGEST_PODIUM_RUN)?.best)).toEqual([3, [['eagles', 2025, null]]]);
    expect(stand(record(records, RecordType.LONGEST_PODIUM_RUN)?.nextBest)).toEqual([1, [['birdies', 2025, null]]]);
  });

  it('names the win with the most ranked entries and its contest, the next biggest after it', () => {
    const records = rankBook([
      contest(2025, [['eagles', 1]], { rankedEntryCount: 12, id: 'masters' }),
      contest(2025, [['birdies', 1]], { rankedEntryCount: 40, id: 'super-bowl' }),
      contest(2025, [['bogeys', 2]], { rankedEntryCount: 60, id: 'march-madness' }),
    ], []);

    expect(stand(record(records, RecordType.BIGGEST_FIELD_WON)?.best)).toEqual([40, [['birdies', 2025, 'super-bowl']]]);
    expect(stand(record(records, RecordType.BIGGEST_FIELD_WON)?.nextBest)).toEqual([12, [['eagles', 2025, 'masters']]]);
  });

  describe('repeat winner', () => {
    /**
     * A perpetual trophy with a plate per `[year, contestId, winners]`, newest first as the trophy
     * keeps them; each Season's previous one is the year before unless `previous` names another.
     */
    const trophy = (plates: Array<[number, string, string[]]>, previous: Record<number, number | null> = {}): PerpetualTrophy<HistoryContest> => ({
      templateId: 'masters-tiered',
      slotDefinitionIds: ['masters'],
      name: 'Masters Tiered',
      templateName: 'Tiered majors pool',
      sportLeagueId: 'pga',
      sportLeagueName: 'PGA Tour',
      contestType: ContestType.TIERED,
      plates: plates.map(([year, contestId, winners]) => {
        const previousYear = year in previous ? previous[year] ?? null : year - 1;
        return { seasonId: `s-${String(year)}`, seasonName: String(year), year, contests: [buildHistoryContest(contestId, year, winners.map((squadId): [string, number] => [squadId, 1]), { previousSeasonId: previousYear === null ? null : `s-${String(previousYear)}` })] };
      }),
    });
    const repeat = (trophies: PerpetualTrophy<HistoryContest>[]) => record(rankRecords([], [], trophies, { hallOfLame: false }), RecordType.REPEAT_WINNER);

    it('counts the most years in a row winning one perpetual trophy, ending in its last year and naming that year\'s contest', () => {
      const best = repeat([trophy([
        [2026, 'masters-2026', ['eagles']],
        [2025, 'masters-2025', ['eagles', 'birdies']],
        [2024, 'masters-2024', ['eagles']],
        [2023, 'masters-2023', ['birdies']],
      ])]);

      // Eagles won 2024 to 2026; Birdies' 2023 and 2025 (a shared 1st) are not in a row.
      expect(stand(best?.best)).toEqual([3, [['eagles', 2026, 'masters-2026']]]);
      expect(best?.nextBest).toBeNull();
    });

    it('breaks a run on a year the league did not run the contest, and keeps wins of different trophies apart', () => {
      const best = repeat([
        trophy([[2026, 'masters-2026', ['eagles']], [2024, 'masters-2024', ['eagles']]]),
        { ...trophy([[2026, 'bowl-2026', ['birdies']], [2025, 'bowl-2025', ['birdies']]]), templateId: 'super-bowl-squares', contestType: ContestType.SQUARES },
        { ...trophy([[2025, 'open-2025', ['eagles']]]), slotDefinitionIds: ['us-open'] },
      ]);

      expect(stand(best?.best)).toEqual([2, [['birdies', 2026, 'bowl-2026']]]);
    });

    it('counts a run across a Season that was never held, since the Season before it in the sport league\'s order is the one two years back', () => {
      // No 2020 Season: 2021's previous Season is 2019's.
      const best = repeat([trophy([[2021, 'masters-2021', ['eagles']], [2019, 'masters-2019', ['eagles']]], { 2021: 2019 })]);

      expect(stand(best?.best)).toEqual([2, [['eagles', 2021, 'masters-2021']]]);
    });

    it('holds no record for a trophy nobody has won twice in a row', () => {
      expect(repeat([trophy([[2026, 'masters-2026', ['eagles']], [2025, 'masters-2025', ['birdies']]])])).toBeUndefined();
    });
  });

  describe('Hall of Lame', () => {
    it('counts 2nd and 4th places, a shared place counting for each', () => {
      const records = rankRecords([
        finish('eagles', 2),
        contest(2025, [['eagles', 2], ['birdies', 2]]),
        finish('birdies', 4),
      ], [], [], { hallOfLame: true });

      expect(stand(record(records, RecordType.MOST_RUNNER_UPS)?.best)).toEqual([2, [['eagles', null, null]]]);
      expect(stand(record(records, RecordType.MOST_RUNNER_UPS)?.nextBest)).toEqual([1, [['birdies', null, null]]]);
      expect(stand(record(records, RecordType.MOST_FOURTHS)?.best)).toEqual([1, [['birdies', null, null]]]);
    });

    it('counts a last place as the worst squad place in a contest of three or more squads, every squad on it on a tie', () => {
      const records = rankRecords([
        contest(2025, [['eagles', 1], ['birdies', 3], ['bogeys', 3]]),
        contest(2025, [['eagles', 1], ['bogeys', 2]]),
        contest(2025, [['eagles', 1], ['birdies', 1], ['bogeys', 1]]),
        contest(2025, [['bogeys', 1], ['eagles', 2], ['birdies', 3]]),
      ], [], [], { hallOfLame: true });

      // Birdies last in big (tied) and again; Bogeys last in big only. A contest of fewer than LAST_PLACE_MIN_SQUADS squads has no last.
      expect(stand(record(records, RecordType.MOST_LAST_PLACES)?.best)).toEqual([2, [['birdies', null, null]]]);
      expect(stand(record(records, RecordType.MOST_LAST_PLACES)?.nextBest)).toEqual([1, [['bogeys', null, null]]]);
    });

    it('gives no last place in a contest of only two squads, however many entries they have', () => {
      // Eagles hold 1st, 3rd, 4th and 5th of five entries; Birdies' one entry is 2nd: a runner-up, not last.
      const records = rankRecords([
        contest(2025, [['eagles', 1], ['birdies', 2]], { rankedEntryCount: 5 }),
      ], [], [], { hallOfLame: true });

      expect(record(records, RecordType.MOST_LAST_PLACES)).toBeUndefined();
      expect(stand(record(records, RecordType.MOST_RUNNER_UPS)?.best)).toEqual([1, [['birdies', null, null]]]);
    });

    it('counts the longest run of contests placed in without a win, in settlement order, a run still going included', () => {
      const records = rankRecords([
        finish('eagles', 2, 2024),
        finish('eagles', 5, 2024),
        finish('eagles', 1),
        finish('birdies', 3),
        finish('eagles', 4),
        finish('birdies', 2, 2026),
      ], [], [], { hallOfLame: true });

      // Eagles went two without a win to 2024, then won; Birdies' two is still running in 2026.
      expect(stand(record(records, RecordType.LONGEST_DROUGHT)?.best)).toEqual([2, [['eagles', 2024, null], ['birdies', 2026, null]]]);
      expect(stand(record(records, RecordType.LONGEST_DROUGHT)?.nextBest)).toBeNull();
    });

    it('leaves the Hall of Lame out when the league hides it, the record book unchanged', () => {
      const finishes = [finish('eagles', 1), finish('birdies', 2), finish('bogeys', 4)];

      const shown = rankRecords(finishes, [], [], { hallOfLame: true }).map((row) => row.type);
      const hidden = rankRecords(finishes, [], [], { hallOfLame: false }).map((row) => row.type);

      expect(shown).toEqual(expect.arrayContaining([RecordType.MOST_RUNNER_UPS, RecordType.MOST_FOURTHS, RecordType.LONGEST_DROUGHT]));
      expect(hidden).toEqual(shown.filter((type) => !isHallOfLameRecord(type)));
      expect(hidden).toContain(RecordType.MOST_WINS_ALL_TIME);
    });
  });
});
