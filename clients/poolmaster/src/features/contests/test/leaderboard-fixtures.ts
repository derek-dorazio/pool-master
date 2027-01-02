import { PodiumPlace } from '@poolmaster/contract';
import type { ContestDetailDto, ContestEntryStandingSummaryDto, ContestLeaderboardResponse } from '@/lib/api';
import { buildContest, buildContestSportEvent } from './contest-admin-fixtures';
import { rosterPicks, standingPick, type RosterPicks } from './entry-standing-fixtures';

const startDate = '2026-04-09T12:00:00.000Z';

/** A live contest whose entries pick a lineup in one golf event. */
export function rosterContestFixture(overrides: Partial<ContestDetailDto> = {}): ContestDetailDto {
  return buildContest({
    name: 'Pick 6',
    status: 'ACTIVE',
    sportEvents: [buildContestSportEvent({ sportEventId: 'event-1', name: 'The Masters', startDate, status: 'IN_PROGRESS' })],
    ...overrides,
  });
}

/** One entry's row, `n`th in place, on its own team (`squad-n`). */
export function rosterRowFixture(n: number, name: string): ContestEntryStandingSummaryDto {
  return {
    id: `entry-${String(n)}`,
    name,
    squad: { id: `squad-${String(n)}`, name: `Team ${String(n)}` },
    position: n,
    tied: false,
    displayPosition: String(n),
    podiumPlace: null,
    totalText: String(n - 10),
    standing: { kind: 'ROSTER' },
  };
}

/** That contest's board: two entries, the best four of six counting, nothing said of a round. */
export function rosterLeaderboardFixture(overrides: Partial<ContestLeaderboardResponse> = {}): ContestLeaderboardResponse {
  return {
    contestId: 'contest-1',
    contestStatus: 'ACTIVE',
    entryCount: overrides.entries?.length ?? 2,
    sportEventId: 'event-1',
    contestSeasonSlotId: 'contest-slot-event-1',
    events: [{ sportEventId: 'event-1', name: 'The Masters', weekName: null, startDate, status: 'IN_PROGRESS', isRevealed: true }],
    standsLevel: false,
    countingRule: { type: 'BEST_N', count: 4, pickCount: 6 },
    currentRound: null,
    entries: [rosterRowFixture(1, 'Birdie Hunters'), rosterRowFixture(2, 'Chalk Talk')],
    answeredAt: '2026-04-11T18:00:00.000Z',
    checkAgainAt: null,
    ...overrides,
  };
}

/** `board` once its contest is final: the API names each entry's place on the podium, first, second and third. */
export function finalBoard<Board extends { entries: ContestEntryStandingSummaryDto[] }>(board: Board): Board {
  const podium: readonly (PodiumPlace | undefined)[] = [PodiumPlace.FIRST, PodiumPlace.SECOND, PodiumPlace.THIRD];
  return { ...board, entries: board.entries.map((entry) => ({ ...entry, podiumPlace: (entry.position === null ? undefined : podium[entry.position - 1]) ?? null })) };
}

/** A lineup in a sport whose scores have no rounds of their own. */
const withoutRounds = { roundNumbers: [], unplayedRoundToParText: null };

/** Golf: a counting pick two rounds in, and one that missed the cut and does not count. */
export const golfLineup = (): RosterPicks => rosterPicks({
  picks: [
    standingPick(),
    standingPick({
      pickId: 'pick-2', participantName: 'Rory McIlroy', isDropped: true, totalText: '+9', tierNumber: 2, eventDisplayPosition: null, standingStatus: 'ELIMINATED',
      golf: { unplayedRoundNumbers: [2], currentRoundNumber: 1, rounds: [{ roundNumber: 1, status: 'FINISHED', periodsCompleted: 18, scoreText: '75' }] },
    }),
  ],
});

/** A race run, its result not official yet. */
export const raceLineup = (): RosterPicks => rosterPicks({
  ...withoutRounds,
  picks: [standingPick({ golf: null, participantName: 'Mystik Dan', totalText: '10', eventDisplayPosition: '1', race: { finishPosition: 1, resultStatus: 'FINISHED', isOfficial: false } })],
});

/** A knockout with the upset bonus on: a team still in, and one that went out in the second round. */
export const knockoutLineup = (): RosterPicks => rosterPicks({
  ...withoutRounds,
  upsetBonus: true,
  picks: [
    standingPick({
      golf: null, eventDisplayPosition: null, participantName: 'Duke', totalText: '7',
      knockout: {
        wins: 2, upsetBonusPoints: 5, standing: 'IN', outInRoundNumber: null, nextGame: null,
        games: [{ roundNumber: 1, opponent: { name: 'Vermont', shortName: 'UVM' }, outcome: 'WON' }, { roundNumber: 2, opponent: { name: 'Texas', shortName: 'TEX' }, outcome: 'WON' }],
      },
    }),
    standingPick({
      pickId: 'pick-2', golf: null, eventDisplayPosition: null, participantName: 'Houston', totalText: '1', tierNumber: 2,
      knockout: {
        wins: 1, upsetBonusPoints: 0, standing: 'OUT', outInRoundNumber: 2, nextGame: null,
        games: [{ roundNumber: 1, opponent: { name: 'Siena', shortName: null }, outcome: 'WON' }, { roundNumber: 2, opponent: { name: 'Iowa', shortName: null }, outcome: 'LOST' }],
      },
    }),
  ],
});

/** Players scored on their stats over several games, each bought out of a cap. */
export const compositeLineup = (): RosterPicks => rosterPicks({
  ...withoutRounds,
  lineupValue: 'PRICE',
  spend: { spent: 42000, salaryCap: 50000 },
  picks: [standingPick({
    golf: null, tierNumber: null, price: 9000, eventDisplayPosition: null, participantName: 'Josh Allen', totalText: '23.6',
    composite: { gameCount: 1, stats: [{ stat: 'PASSING_TOUCHDOWNS', value: 2, points: 12 }, { stat: 'PASSING_YARDS', value: 290, points: 11.6 }] },
  })],
});

/** A board's read once the API has answered it. */
export function answeredRead<Board>(data: Board) {
  return { data, error: null, isError: false, isLoading: false, refetch: () => Promise.resolve() };
}

/** Both of a board's reads answered: the whole board, and the rows kept of it (all of them unless `kept` says which). */
export function bothAnswered<Board extends { entries: ContestEntryStandingSummaryDto[] }>(board: Board, kept: readonly string[] | null = null) {
  return { whole: answeredRead(board), shown: answeredRead(kept === null ? board : { ...board, entries: board.entries.filter((entry) => kept.includes(entry.id)) }) };
}
